import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postProdProject } from '@/routes/prod/projects';
import { POST as postProdTicket } from '@/routes/prod/tickets';
import { POST as postProdStep } from '@/routes/prod/ticketStep';
import {
  applyFilePatches,
  computeLineDiff,
  extractLocalImportsFromContent,
  fetchRepoFileContent,
  invalidateGithubReadCache,
  listRepoFilesWithFallback,
} from '@/server/github/gitExecutor';
import {
  extractJiraRequirementSections,
  parseJiraDescription,
} from '@/server/jira/adfParser';
import { getTicketDetail, resetMemoryStoreForTest } from '@/server/repositories/mspRepository';
import {
  detectUnsafeFullFileOverwrite,
  extractJsonObject,
  loadRepoContextForTicket,
  validateImplementationArtifacts,
} from '@/server/workflow/agentHelpers';

const SAME_ORIGIN_HEADERS = {
  'Content-Type': 'application/json',
  origin: 'http://localhost:3000',
};

describe('AI Pipeline Accuracy, Jira ADF Parsing, Repo Context & Guardrails', () => {
  beforeEach(() => {
    delete process.env.DATABASE_URL;
    delete process.env.MSP_API_KEY;
    delete process.env.AI_PROVIDER;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GITHUB_TOKEN;
    resetMemoryStoreForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.AI_PROVIDER;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GITHUB_TOKEN;
  });

  it('parses Jira ADF JSON preserving quotes, nested lists, expected behavior, and acceptance criteria', () => {
    const adf = {
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Overview: ', marks: [{ type: 'strong' }] },
            {
              type: 'text',
              text: 'Users can click on "View Project" to open a new page with complete details.',
            },
          ],
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Expected Behavior:', marks: [{ type: 'strong' }] }],
        },
        {
          type: 'orderedList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'Each project card should have a "View Project" button.' }],
                },
              ],
            },
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'Add a "Back to Projects" button.' }],
                },
              ],
            },
          ],
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Acceptance Criteria:', marks: [{ type: 'strong' }] }],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    { type: 'text', text: 'Clicking "View Project" on any project card navigates to its details page.' },
                  ],
                },
              ],
            },
            {
              type: 'listItem',
              content: [
                {
                  type: 'paragraph',
                  content: [{ type: 'text', text: 'Navigation back works without console errors.' }],
                },
              ],
            },
          ],
        },
      ],
    };

    const md = parseJiraDescription(adf);
    expect(md).toContain('"View Project"');
    expect(md).toContain('"Back to Projects"');
    expect(md).toContain('1. Each project card should have a "View Project" button.');

    const sections = extractJiraRequirementSections(md);
    expect(sections.expectedBehaviour).toContain('Each project card should have a "View Project" button.');
    expect(sections.expectedBehaviour).toContain('Add a "Back to Projects" button.');
    expect(sections.rawAcceptanceCriteria).toEqual([
      'Clicking "View Project" on any project card navigates to its details page.',
      'Navigation back works without console errors.',
    ]);
  });

  it('extracts JSON safely even with nested backticks, resolves local imports, guards overwrites, and computes LCS diffs', () => {
    const fencedWithInnerBackticks = [
      '```json',
      '{',
      '  "implementation_summary": "Added code block docs",',
      '  "edits": [{ "path": "src/a.ts", "action": "create", "content": "const md = \'```ts\\nhello\\n```\';" }]',
      '}',
      '```',
    ].join('\n');
    const extracted = extractJsonObject(fencedWithInnerBackticks);
    expect(extracted.ok).toBe(true);
    if (extracted.ok) {
      expect(extracted.data.implementation_summary).toBe('Added code block docs');
    }

    const truncated = extractJsonObject('{"edits":[{"path":"src/page.tsx","content":"export default function');
    expect(truncated.ok).toBe(false);
    if (!truncated.ok) {
      expect(truncated.reason).toMatch(/Truncated JSON/i);
    }

    const repoFiles = [
      'src/components/ProjectsSection.tsx',
      'src/components/Icons.tsx',
      'src/data/profile.ts',
      'src/app/globals.css',
    ];
    const imports = extractLocalImportsFromContent(
      'src/components/ProjectsSection.tsx',
      `import { profileData } from "@/data/profile";\nimport { GithubIcon } from "./Icons";`,
      repoFiles
    );
    expect(imports).toEqual(['src/data/profile.ts', 'src/components/Icons.tsx']);

    const largeOrig = Array.from({ length: 50 }, (_, i) => `const line${i} = ${i};`).join('\n');
    expect(detectUnsafeFullFileOverwrite(largeOrig, 'const line0 = 0;\n// ... existing code\nconst line49 = 49;')).toBeTruthy();

    const patchedWithLineNums = applyFilePatches(
      'export function a() {\n  const x = 1;\n  return x;\n}\n',
      [{ search: '2: const x = 1;\n3: return x;', replace: '  const x = 2;\n  return x;' }]
    );
    expect(patchedWithLineNums.ok).toBe(true);
    expect(patchedWithLineNums.content).toContain('const x = 2;');

    const diff = computeLineDiff('{\n  return 1;\n}\n', '{\n  const x = 2;\n  return x;\n}\n');
    expect(diff.added).toBe(2);
    expect(diff.removed).toBe(1);
    expect(diff.preview).toContain('+   const x = 2;');
  });

  it('falls back to reading main/master tree when target working branch does not exist yet on GitHub', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/git/trees/dev?')) {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      if (url.includes('/git/trees/main?')) {
        return new Response(
          JSON.stringify({
            tree: [
              { path: 'package.json', type: 'blob' },
              { path: 'src/app/page.tsx', type: 'blob' },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const tree = await listRepoFilesWithFallback('org/app', ['dev', 'main'], 'ghp_token');
    expect(tree.resolvedRef).toBe('main');
    expect(tree.files).toEqual(['package.json', 'src/app/page.tsx']);
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('implements real Next.js code changes (never docs/ai-changes/*.md) and recovers automatically from A2 token truncation', async () => {
    const repoFilesMap: Record<string, string> = {
      'package.json': JSON.stringify({ name: 'portfolio', dependencies: { next: '14.2.0', react: '18.3.0' } }),
      'next.config.mjs': 'export default { output: "export" };\n',
      'src/data/profile.ts': [
        'export interface ProjectItem {',
        '  title: string;',
        '  subtitle: string;',
        '  category: "Android" | "Architecture" | "Tools";',
        '  description: string;',
        '}',
        'export const profileData = {',
        '  projects: [{ title: "PulsePay", subtitle: "Expense App", category: "Android", description: "Track UPI." }] as ProjectItem[],',
        '};',
      ].join('\n'),
      'src/components/ProjectsSection.tsx': [
        '"use client";',
        'import React from "react";',
        'import { profileData } from "@/data/profile";',
        'export function ProjectsSection() {',
        '  return (',
        '    <div className="projects-grid">',
        '      {profileData.projects.map((project) => (',
        '        <article key={project.title} className="project-card">',
        '          <h3>{project.title}</h3>',
        '        </article>',
        '      ))}',
        '    </div>',
        '  );',
        '}',
      ].join('\n'),
      'src/app/page.tsx': 'import { ProjectsSection } from "@/components/ProjectsSection";\nexport default function HomePage() { return <ProjectsSection />; }\n',
    };

    const committedEdits: Array<{ path: string; content: string }> = [];
    let geminiCalls = 0;
    const seenGeminiBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();

      // Mock GitHub API
      if (url.includes('api.github.com/repos/adarshg2300/demo_ai_project')) {
        if (url.includes('/git/trees/')) {
          return new Response(
            JSON.stringify({
              tree: Object.keys(repoFilesMap).map((path) => ({ path, type: 'blob' })),
            }),
            { status: 200 }
          );
        }
        if (method === 'GET' && url.includes('/contents/')) {
          const match = url.match(/\/contents\/([^?]+)\?ref=([^&]+)/);
          const filePath = match ? decodeURIComponent(match[1]) : '';
          const ref = match ? decodeURIComponent(match[2]) : '';
          if (ref.startsWith('ai/')) {
            const committed = committedEdits.find((c) => c.path === filePath);
            if (committed) {
              return new Response(
                JSON.stringify({
                  path: filePath,
                  sha: 'committedsha1234',
                  encoding: 'base64',
                  content: Buffer.from(committed.content, 'utf8').toString('base64'),
                }),
                { status: 200 }
              );
            }
          }
          if (repoFilesMap[filePath]) {
            return new Response(
              JSON.stringify({
                path: filePath,
                sha: `sha-${filePath}`,
                encoding: 'base64',
                content: Buffer.from(repoFilesMap[filePath], 'utf8').toString('base64'),
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        }
        if (method === 'GET' && url.endsWith('/git/ref/heads/dev')) {
          return new Response(
            JSON.stringify({ object: { sha: 'devbase00000000000000000000000000000000' } }),
            { status: 200 }
          );
        }
        if (method === 'POST' && url.endsWith('/git/refs')) {
          return new Response(JSON.stringify({ ref: 'refs/heads/ai/DAP-2' }), { status: 201 });
        }
        if (method === 'PUT' && url.includes('/contents/')) {
          const match = url.match(/\/contents\/(.+)$/);
          const filePath = match ? decodeURIComponent(match[1]) : '';
          const body = JSON.parse(String(init?.body || '{}')) as { content?: string };
          const decoded = Buffer.from(body.content || '', 'base64').toString('utf8');
          committedEdits.push({ path: filePath, content: decoded });
          return new Response(
            JSON.stringify({
              commit: {
                sha: `commitsha${committedEdits.length}0000000000`,
                html_url: `https://github.com/adarshg2300/demo_ai_project/commit/${committedEdits.length}`,
              },
            }),
            { status: 200 }
          );
        }
        if (method === 'GET' && url.includes('/pulls?state=open')) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        if (method === 'POST' && url.endsWith('/pulls')) {
          return new Response(
            JSON.stringify({ number: 12, html_url: 'https://github.com/adarshg2300/demo_ai_project/pull/12' }),
            { status: 201 }
          );
        }
        if (method === 'GET' && url.endsWith('/pulls/12')) {
          return new Response(
            JSON.stringify({
              base: { ref: 'dev' },
              head: { ref: 'ai/DAP-2-add-project-details-page-on-clic', sha: 'commitsha20000000000' },
              merged: false,
              html_url: 'https://github.com/adarshg2300/demo_ai_project/pull/12',
            }),
            { status: 200 }
          );
        }
        if (method === 'PUT' && url.endsWith('/pulls/12/merge')) {
          return new Response(
            JSON.stringify({ sha: 'mergedsha99999999999', merged: true }),
            { status: 200 }
          );
        }
        if (method === 'DELETE' && url.includes('/git/refs/heads/')) {
          return new Response(null, { status: 204 });
        }
      }

      // Mock Gemini API
      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls += 1;
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
        seenGeminiBodies.push(body);

        // Call 1: A1 RequirementSpec (sees Next.js files & package.json)
        if (geminiCalls === 1) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          summary: 'Add dedicated static-exported Project Details route and View Project link.',
                          clarity_score: 0.95,
                          risk: 'low',
                          acceptance_criteria: [
                            { id: 'AC1', given: 'ProjectsSection renders cards', when: 'User clicks View Project', then: 'Navigates to /projects/[slug]' },
                          ],
                          affected_paths: [
                            { path: 'src/data/profile.ts', action: 'modify', module: 'data', reason: 'Add slug and detailed fields' },
                            { path: 'src/components/ProjectsSection.tsx', action: 'modify', module: 'components', reason: 'Add View Project link' },
                            { path: 'src/app/projects/[slug]/page.tsx', action: 'create', module: 'app', reason: 'Project Details route with generateStaticParams' },
                          ],
                          implementation_outline: ['Update profileData', 'Add View Project button', 'Create /projects/[slug]/page.tsx'],
                          test_plan: ['Verify static export route'],
                          out_of_scope: ['Backend DB'],
                        }),
                      },
                    ],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 250 },
            }),
            { status: 200 }
          );
        }

        // Call 2: A2 Attempt 1 -> simulate MAX_TOKENS truncated JSON!
        if (geminiCalls === 2) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'MAX_TOKENS',
                  content: { parts: [{ text: '{"implementation_summary":"Starting","edits":[{"path":"src/app/projects/[slug]/page.tsx","content":"export default function' }] },
                },
              ],
              usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 8192 },
            }),
            { status: 200 }
          );
        }

        // Call 3: A2 Attempt 2 (self-repair) -> emits clean patches + new page!
        if (geminiCalls === 3) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          implementation_summary: 'Added Project Details page and View Project navigation.',
                          edits: [
                            {
                              path: 'src/components/ProjectsSection.tsx',
                              action: 'modify',
                              patches: [
                                {
                                  search: '          <h3>{project.title}</h3>\n        </article>',
                                  replace: '          <h3>{project.title}</h3>\n          <a href={`/projects/${encodeURIComponent(project.title.toLowerCase())}`}>View Project</a>\n        </article>',
                                },
                              ],
                              summary: 'Add View Project link to project card',
                            },
                            {
                              path: 'src/app/projects/[slug]/page.tsx',
                              action: 'create',
                              content: [
                                'import Link from "next/link";',
                                'import { profileData } from "@/data/profile";',
                                'export function generateStaticParams() {',
                                '  return profileData.projects.map((p) => ({ slug: p.title.toLowerCase() }));',
                                '}',
                                'export default function ProjectDetailsPage({ params }: { params: { slug: string } }) {',
                                '  const project = profileData.projects.find((p) => p.title.toLowerCase() === params.slug);',
                                '  return <main><h1>{project?.title}</h1><Link href="/#projects">Back to Projects</Link></main>;',
                                '}',
                              ].join('\n'),
                              summary: 'Create Project Details static route page',
                            },
                          ],
                          tests_written: ['Verify View Project navigates to details page'],
                        }),
                      },
                    ],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 1100, candidatesTokenCount: 450 },
            }),
            { status: 200 }
          );
        }

        // Call 4: A3 Testing -> PASS
        if (geminiCalls === 4) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          verdict: 'PASS',
                          regression_check: 'All acceptance criteria implemented in real React/Next.js files.',
                          missing_tests: [],
                          failures: [],
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }

        // Call 5: A4 Code Review -> APPROVE
        return new Response(
          JSON.stringify({
            candidates: [
              {
                finishReason: 'STOP',
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        verdict: 'APPROVE',
                        scope_compliant: true,
                        sast_summary: 'No security or static export issues found.',
                        findings: [],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      return new Response('Not found', { status: 404 });
    });

    process.env.AI_PROVIDER = 'gemini';
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    process.env.GITHUB_TOKEN = 'test-gh-token';

    const projRes = await postProdProject(
      new Request('http://localhost:3000/api/prod/projects', {
        method: 'POST',
        headers: { ...SAME_ORIGIN_HEADERS, 'x-user-role': 'Admin' },
        body: JSON.stringify({
          projectKey: 'DAP',
          name: 'Demo AI Portfolio',
          integrationConfig: {
            githubRepo: 'adarshg2300/demo_ai_project',
            workingBranch: 'dev',
            protectedBranch: 'main',
            aiProvider: 'gemini',
          },
        }),
      })
    );
    expect(projRes.status).toBe(201);
    const project = (await projRes.json()).data.project;

    const tktRes = await postProdTicket(
      new Request('http://localhost:3000/api/prod/tickets', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectId: project.id,
          ticketKey: 'DAP-2',
          title: 'Add Project Details page on clicking "View Project"',
          description: 'Each project card should link to a dedicated Project Details page.',
          category: 'Small feature',
          risk: 'low',
          targetBranch: 'dev',
          autoStart: false,
        }),
      })
    );
    expect(tktRes.status).toBe(201);

    // Step through entire pipeline (9 steps: NEW -> ... -> MERGED_TO_DEVELOP)
    for (let i = 0; i < 9; i++) {
      const stepRes = await postProdStep(
        new Request('http://localhost:3000/api/prod/tickets/DAP-2/step', { method: 'POST' }),
        { params: { id: 'DAP-2' } }
      );
      expect(stepRes.status).toBe(200);
    }

    const detail = await getTicketDetail('tenant-msp-default', 'DAP-2');
    expect(detail?.ticket.state).toBe('MERGED_TO_DEVELOP');

    // Verify Gemini received responseMimeType=application/json and maxOutputTokens=8192 for A2
    const a2ReqConfig = (seenGeminiBodies[1] as { generationConfig?: { maxOutputTokens?: number; responseMimeType?: string } }).generationConfig;
    expect(a2ReqConfig?.maxOutputTokens).toBe(8192);
    expect(a2ReqConfig?.responseMimeType).toBe('application/json');

    // Verify ONLY real source files were committed (NEVER docs/ai-changes/DAP-2.md!)
    expect(committedEdits.map((c) => c.path)).toEqual([
      'src/components/ProjectsSection.tsx',
      'src/app/projects/[slug]/page.tsx',
    ]);
    expect(committedEdits.some((c) => c.path.includes('docs/ai-changes'))).toBe(false);
    expect(committedEdits[0].content).toContain('View Project');
    expect(committedEdits[1].content).toContain('generateStaticParams');
  });

  it('refuses docs-only fallback in real AI mode, escalates cleanly, and prevents A3/A4 fake PASS/APPROVE', async () => {
    let geminiCalls = 0;
    const githubWrites: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();

      if (url.includes('api.github.com')) {
        if (url.includes('/git/trees/')) {
          return new Response(
            JSON.stringify({ tree: [{ path: 'src/index.ts', type: 'blob' }] }),
            { status: 200 }
          );
        }
        if (method === 'GET' && url.includes('/contents/src/index.ts')) {
          return new Response(
            JSON.stringify({
              path: 'src/index.ts',
              sha: 'abc',
              encoding: 'base64',
              content: Buffer.from('export const ok = true;\n', 'utf8').toString('base64'),
            }),
            { status: 200 }
          );
        }
        if (method === 'PUT') {
          githubWrites.push(url);
        }
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }

      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls += 1;
        // Call 1: A1 spec
        if (geminiCalls === 1) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          summary: 'Implement billing endpoint',
                          clarity_score: 0.9,
                          risk: 'low',
                          acceptance_criteria: [{ id: 'AC1', given: 'API up', when: 'called', then: 'returns JSON' }],
                          affected_paths: [{ path: 'src/index.ts', action: 'modify', module: 'core', reason: 'Add endpoint' }],
                          implementation_outline: ['Update src/index.ts'],
                          test_plan: ['Test endpoint'],
                          out_of_scope: ['None'],
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }
        // Call 2 & 3: A2 attempts only return a markdown file instead of code
        return new Response(
          JSON.stringify({
            candidates: [
              {
                finishReason: 'STOP',
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        implementation_summary: 'Documented change',
                        edits: [
                          {
                            path: 'docs/ai-changes/FEAT-9.md',
                            action: 'create',
                            content: '# FEAT-9\nOnly docs',
                            summary: 'Doc only',
                          },
                        ],
                        tests_written: [],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }

      return new Response('Not found', { status: 404 });
    });

    process.env.AI_PROVIDER = 'gemini';
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    process.env.GITHUB_TOKEN = 'test-gh-token';

    const projRes = await postProdProject(
      new Request('http://localhost:3000/api/prod/projects', {
        method: 'POST',
        headers: { ...SAME_ORIGIN_HEADERS, 'x-user-role': 'Admin' },
        body: JSON.stringify({
          projectKey: 'FEAT',
          name: 'Backend API',
          integrationConfig: {
            githubRepo: 'org/backend-api',
            workingBranch: 'develop',
            protectedBranch: 'main',
            aiProvider: 'gemini',
          },
        }),
      })
    );
    const project = (await projRes.json()).data.project;

    await postProdTicket(
      new Request('http://localhost:3000/api/prod/tickets', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectId: project.id,
          ticketKey: 'FEAT-9',
          title: 'Add billing summary route',
          description: 'Implement GET /billing/summary',
          category: 'Small feature',
          risk: 'low',
          autoStart: false,
        }),
      })
    );

    // Run NEW -> ANALYZING -> READY_FOR_DEV -> DEVELOPING -> A2 execution
    for (let i = 0; i < 4; i++) {
      await postProdStep(
        new Request('http://localhost:3000/api/prod/tickets/FEAT-9/step', { method: 'POST' }),
        { params: { id: 'FEAT-9' } }
      );
    }

    const detail = await getTicketDetail('tenant-msp-default', 'FEAT-9');
    expect(detail?.ticket.state).toBe('ESCALATED');
    expect(detail?.ticket.escalationSummary).toContain('documentation (.md)');
    expect(githubWrites).toHaveLength(0);
    expect(detail?.approvals.some((a) => a.approvalType === 'Escalation decision')).toBe(true);

    // Also verify A3/A4 static artifact guard catches doc-only ImplementationReport directly
    const artifactCheck = validateImplementationArtifacts({
      filesChanged: [
        { path: 'docs/ai-changes/FEAT-9.md', status: 'added', added_lines: 20, removed_lines: 0, diff_preview: '+ # Doc' },
      ],
      ticketCategory: 'Small feature',
      aiActive: true,
    });
    expect(artifactCheck.valid).toBe(false);
    expect(artifactCheck.issues[0]).toMatch(/Missing source code implementation/i);
  });

  it('never defaults A3 to PASS or A4 to APPROVE when real AI errors or returns invalid JSON', async () => {
    let geminiCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls += 1;
        // Call 1: A1 valid spec
        if (geminiCalls === 1) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          summary: 'Add health field',
                          clarity_score: 0.9,
                          risk: 'low',
                          acceptance_criteria: [{ id: 'AC1', given: 'API up', when: 'GET /health', then: 'includes ok' }],
                          affected_paths: [{ path: 'src/health.ts', action: 'create', module: 'health', reason: 'Add handler' }],
                          implementation_outline: ['Create src/health.ts'],
                          test_plan: ['Test GET /health'],
                          out_of_scope: ['None'],
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }
        // Call 2: A2 valid code edit
        if (geminiCalls === 2) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          implementation_summary: 'Created src/health.ts',
                          edits: [
                            {
                              path: 'src/health.ts',
                              action: 'create',
                              content: 'export const health = () => ({ ok: true });\n',
                              summary: 'Add health handler',
                            },
                          ],
                          tests_written: ['Verify GET /health returns ok'],
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }
        // Call 3 & 4: A3 returns garbage non-JSON twice
        if (geminiCalls === 3 || geminiCalls === 4) {
          return new Response(
            JSON.stringify({
              candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Looks fine maybe???' }] } }],
            }),
            { status: 200 }
          );
        }
        // Call 5: A3 passes on retry if needed, or Call 5+ A4 returns 500 error
        return new Response('Upstream error', { status: 500 });
      }
      return new Response('Not found', { status: 404 });
    });

    process.env.AI_PROVIDER = 'gemini';
    process.env.GEMINI_API_KEY = 'test-gemini-key';

    const projRes = await postProdProject(
      new Request('http://localhost:3000/api/prod/projects', {
        method: 'POST',
        headers: { ...SAME_ORIGIN_HEADERS, 'x-user-role': 'Admin' },
        body: JSON.stringify({
          projectKey: 'SAFE',
          name: 'FailSafe App',
          integrationConfig: {
            githubRepo: 'org/failsafe',
            workingBranch: 'develop',
            protectedBranch: 'main',
            aiProvider: 'gemini',
          },
        }),
      })
    );
    const project = (await projRes.json()).data.project;

    await postProdTicket(
      new Request('http://localhost:3000/api/prod/tickets', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectId: project.id,
          ticketKey: 'SAFE-1',
          title: 'Add health endpoint',
          description: 'Return ok true',
          category: 'Small feature',
          risk: 'low',
          autoStart: false,
        }),
      })
    );

    // NEW -> ANALYZING -> READY_FOR_DEV -> DEVELOPING -> CI -> TESTING -> TESTS_FAILED (A3 saw garbage -> must FAIL!)
    for (let i = 0; i < 6; i++) {
      await postProdStep(
        new Request('http://localhost:3000/api/prod/tickets/SAFE-1/step', { method: 'POST' }),
        { params: { id: 'SAFE-1' } }
      );
    }

    const afterA3 = await getTicketDetail('tenant-msp-default', 'SAFE-1');
    expect(afterA3?.ticket.state).toBe('TESTS_FAILED');
    const latestTest = afterA3?.contracts.filter((c) => c.contractKind === 'TestReport').pop();
    expect((latestTest?.payload as { verdict: string }).verdict).toBe('FAIL');
  });

  it('loads repo context concurrently with progress callbacks and supports GitHub read cache invalidation', async () => {
    let activeFetches = 0;
    let maxConcurrentFetches = 0;
    let fileFetchCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/git/trees/')) {
        return new Response(
          JSON.stringify({
            tree: [
              { path: 'package.json', type: 'blob' },
              { path: 'src/app/page.tsx', type: 'blob' },
              { path: 'src/components/Navbar.tsx', type: 'blob' },
              { path: 'src/lib/helper.ts', type: 'blob' },
              { path: 'src/lib/theme.ts', type: 'blob' },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.includes('/contents/')) {
        activeFetches += 1;
        maxConcurrentFetches = Math.max(maxConcurrentFetches, activeFetches);
        fileFetchCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        activeFetches -= 1;

        const fileContent = url.includes('Navbar.tsx')
          ? `import { helper } from '../lib/helper';\nexport const Navbar = () => helper();`
          : `export const version = ${fileFetchCount};`;

        return new Response(
          JSON.stringify({
            path: url.split('/contents/')[1]?.split('?')[0] ?? 'file.ts',
            sha: `sha-${fileFetchCount}`,
            encoding: 'base64',
            content: Buffer.from(fileContent, 'utf8').toString('base64'),
          }),
          { status: 200 }
        );
      }

      return new Response('Not found', { status: 404 });
    });

    const progressUpdates: string[] = [];
    const ctx = await loadRepoContextForTicket({
      repoName: 'acme/parallel-app',
      candidateRefs: ['develop'],
      githubToken: 'ghp_test_token_parallel',
      searchHintText: 'Navbar footer page helper theme',
      maxFiles: 5,
      concurrency: 4,
      onProgress: (msg) => progressUpdates.push(msg),
    });

    expect(ctx.fetchedFiles.length).toBe(5);
    expect(maxConcurrentFetches).toBeGreaterThanOrEqual(2);
    expect(progressUpdates.some((m) => m.includes('Scanning repository'))).toBe(true);
    expect(progressUpdates.some((m) => m.includes('Reading'))).toBe(true);

    // Explicit opt-in cache behavior in test runtime + invalidation
    invalidateGithubReadCache('acme/parallel-app');
    const callsBeforeCache = fileFetchCount;
    const f1 = await fetchRepoFileContent(
      'acme/parallel-app',
      'package.json',
      'develop',
      'ghp_test_token_parallel',
      { forceCacheInTest: true }
    );
    const f2 = await fetchRepoFileContent(
      'acme/parallel-app',
      'package.json',
      'develop',
      'ghp_test_token_parallel',
      { forceCacheInTest: true }
    );
    expect(f1?.content).toBe(f2?.content);
    expect(fileFetchCount).toBe(callsBeforeCache + 1);

    invalidateGithubReadCache('acme/parallel-app');
    await fetchRepoFileContent(
      'acme/parallel-app',
      'package.json',
      'develop',
      'ghp_test_token_parallel',
      { forceCacheInTest: true }
    );
    expect(fileFetchCount).toBe(callsBeforeCache + 2);
  });
});
