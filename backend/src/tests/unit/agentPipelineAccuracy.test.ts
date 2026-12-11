import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postApprovalDecide } from '@/routes/approvalDecide';
import { POST as postProdProject } from '@/routes/prod/projects';
import { GET as getProdStatus } from '@/routes/prod/status';
import { POST as postProdTicket } from '@/routes/prod/tickets';
import { POST as postProdRetry } from '@/routes/prod/ticketRetry';
import { POST as postProdStep } from '@/routes/prod/ticketStep';
import { resetAutoRunnersForTest } from '@/server/workflow/autoRunner';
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
    delete process.env.AI_MODEL;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.GITHUB_TOKEN;
    resetAutoRunnersForTest();
    resetMemoryStoreForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAutoRunnersForTest();
    delete process.env.AI_PROVIDER;
    delete process.env.AI_MODEL;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;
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

    // Verify Gemini received responseMimeType=application/json and >= 8192 maxOutputTokens for A2
    const a2ReqConfig = (seenGeminiBodies[1] as { generationConfig?: { maxOutputTokens?: number; responseMimeType?: string } }).generationConfig;
    expect(a2ReqConfig?.maxOutputTokens).toBeGreaterThanOrEqual(8192);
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

  const makeGeminiJsonResponse = (payload: unknown) =>
    new Response(
      JSON.stringify({
        candidates: [
          {
            finishReason: 'STOP',
            content: { parts: [{ text: JSON.stringify(payload) }] },
          },
        ],
      }),
      { status: 200 }
    );

  const makeGroqJsonResponse = (payload: unknown) =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(payload) } }],
      }),
      { status: 200 }
    );

  const handleBasicGithubGet = (url: string, method: string, writes?: string[]): Response | null => {
    if (!url.includes('api.github.com/repos/')) return null;
    if (url.includes('/git/trees/')) {
      return new Response(
        JSON.stringify({
          tree: [
            { path: 'package.json', type: 'blob' },
            { path: 'src/index.ts', type: 'blob' },
          ],
        }),
        { status: 200 }
      );
    }
    if (method === 'GET' && url.includes('/contents/')) {
      const content = url.includes('package.json')
        ? JSON.stringify({ name: 'test-app', scripts: { test: 'vitest' } })
        : 'export const ok = true;\n';
      return new Response(
        JSON.stringify({
          path: url.includes('package.json') ? 'package.json' : 'src/index.ts',
          sha: 'abc123',
          encoding: 'base64',
          content: Buffer.from(content, 'utf8').toString('base64'),
        }),
        { status: 200 }
      );
    }
    if (method === 'GET' && url.includes('/git/ref/heads/')) {
      return new Response(
        JSON.stringify({ object: { sha: 'base000000000000000000000000000000000000' } }),
        { status: 200 }
      );
    }
    if (method === 'POST' && url.endsWith('/git/refs')) {
      return new Response(JSON.stringify({ ref: 'refs/heads/ai/test' }), { status: 201 });
    }
    if (method === 'PUT') {
      writes?.push(url);
      return new Response(JSON.stringify({ commit: { sha: 'commit123' } }), { status: 200 });
    }
    if (method === 'POST' && url.endsWith('/pulls')) {
      return new Response(
        JSON.stringify({ html_url: 'https://github.com/org/app/pull/1', number: 1 }),
        { status: 201 }
      );
    }
    return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
  };

  it('retries transient 503 high-demand AI API error up to twice automatically and proceeds cleanly on 3rd 200 response', async () => {
    let geminiCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const ghRes = handleBasicGithubGet(url, (init?.method || 'GET').toUpperCase());
      if (ghRes) return ghRes;

      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls += 1;
        if (geminiCalls <= 2) {
          return new Response(
            JSON.stringify({ error: { message: 'This model is currently experiencing high demand.' } }),
            { status: 503 }
          );
        }
        return makeGeminiJsonResponse({
          summary: 'Add health field',
          clarity_score: 0.92,
          risk: 'low',
          acceptance_criteria: [{ id: 'AC1', given: 'API up', when: 'GET /health', then: 'includes status' }],
          affected_paths: [{ path: 'src/index.ts', action: 'modify', module: 'core', reason: 'Update export' }],
          implementation_outline: ['Update src/index.ts'],
          test_plan: ['Verify src/index.ts'],
          out_of_scope: ['None'],
        });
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
          projectKey: 'RETRY',
          name: 'Retry App',
          integrationConfig: {
            githubRepo: 'org/retry-app',
            workingBranch: 'dev',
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
          ticketKey: 'RETRY-1',
          title: 'Add health field',
          description: 'Update exported health payload',
          category: 'Small feature',
          risk: 'low',
          autoStart: false,
        }),
      })
    );

    for (let i = 0; i < 2; i++) {
      await postProdStep(
        new Request('http://localhost:3000/api/prod/tickets/RETRY-1/step', { method: 'POST' }),
        { params: { id: 'RETRY-1' } }
      );
    }

    const detail = await getTicketDetail('tenant-msp-default', 'RETRY-1');
    expect(geminiCalls).toBe(3);
    expect(detail?.ticket.state).toBe('READY_FOR_DEV');
    expect(detail?.contracts.some((c) => c.contractKind === 'RequirementSpec')).toBe(true);
  });

  it('halts with zero commits and no fake spec or docs/ai-changes/*.md when AI returns 503 in A1 or A2 (even on Documentation task)', async () => {
    const githubWrites: string[] = [];
    let geminiCalls = 0;
    let failMode: 'always503' | 'a2_503' = 'always503';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const ghRes = handleBasicGithubGet(url, (init?.method || 'GET').toUpperCase(), githubWrites);
      if (ghRes) return ghRes;

      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls += 1;
        if (failMode === 'a2_503' && geminiCalls === 1) {
          return makeGeminiJsonResponse({
            summary: 'Update API docs',
            clarity_score: 0.9,
            risk: 'low',
            acceptance_criteria: [{ id: 'AC1', given: 'Docs exist', when: 'updated', then: 'accurate' }],
            affected_paths: [{ path: 'README.md', action: 'modify', module: 'docs', reason: 'Add endpoint docs' }],
            implementation_outline: ['Update README.md'],
            test_plan: ['Verify markdown'],
            out_of_scope: ['None'],
          });
        }
        return new Response(
          JSON.stringify({
            error: { message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary.' },
          }),
          { status: 503 }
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
          projectKey: 'ERR',
          name: 'Outage Safe App',
          integrationConfig: {
            githubRepo: 'adarshg2300/demo_ai_project',
            workingBranch: 'dev',
            protectedBranch: 'main',
            aiProvider: 'gemini',
          },
        }),
      })
    );
    const project = (await projRes.json()).data.project;

    // Case 1: A1 outage -> must escalate with NO RequirementSpec created
    await postProdTicket(
      new Request('http://localhost:3000/api/prod/tickets', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectId: project.id,
          ticketKey: 'ERR-1',
          title: 'Add metrics endpoint',
          description: 'Expose metrics',
          category: 'Small feature',
          risk: 'low',
          autoStart: false,
        }),
      })
    );

    for (let i = 0; i < 2; i++) {
      await postProdStep(
        new Request('http://localhost:3000/api/prod/tickets/ERR-1/step', { method: 'POST' }),
        { params: { id: 'ERR-1' } }
      );
    }

    const err1 = await getTicketDetail('tenant-msp-default', 'ERR-1');
    expect(err1?.ticket.state).toBe('ESCALATED');
    expect(err1?.contracts.filter((c) => c.contractKind === 'RequirementSpec')).toHaveLength(0);
    expect(err1?.approvals.some((a) => a.approvalType === 'Escalation decision' && a.status === 'Pending')).toBe(true);
    expect(githubWrites).toHaveLength(0);

    // Case 2: A2 outage even on Documentation task -> must NOT commit docs/ai-changes/ERR-2.md
    failMode = 'a2_503';
    geminiCalls = 0;
    await postProdTicket(
      new Request('http://localhost:3000/api/prod/tickets', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectId: project.id,
          ticketKey: 'ERR-2',
          title: 'Update architecture doc',
          description: 'Document API usage',
          category: 'Documentation task',
          risk: 'low',
          autoStart: false,
        }),
      })
    );

    for (let i = 0; i < 4; i++) {
      await postProdStep(
        new Request('http://localhost:3000/api/prod/tickets/ERR-2/step', { method: 'POST' }),
        { params: { id: 'ERR-2' } }
      );
    }

    const err2 = await getTicketDetail('tenant-msp-default', 'ERR-2');
    expect(err2?.ticket.state).toBe('ESCALATED');
    expect(githubWrites).toHaveLength(0);
    expect(err2?.ticket.escalationSummary).toContain('halted without committing');
    expect(err2?.ticket.escalationSummary).toContain('503');
    expect(err2?.approvals.some((a) => a.approvalType === 'Escalation decision' && a.status === 'Pending')).toBe(true);
  });

  it('escalates A3 QA model API error to human without blaming A2 code, and allows switching AI model + API key via decide or retry routes', async () => {
    const githubWrites: string[] = [];
    let geminiCalls = 0;
    let groqCalls = 0;
    let seenGroqAuthHeader = '';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();
      const ghRes = handleBasicGithubGet(url, method, githubWrites);
      if (ghRes) return ghRes;

      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls += 1;
        // Ticket SW-1 call 1..3 (initial + 2 transient retries): Gemini 503 in A1
        if (geminiCalls <= 3) {
          return new Response(
            JSON.stringify({ error: { message: '503 model high demand' } }),
            { status: 503 }
          );
        }
        // Ticket SW-2 / QA-1: call 4 A1 OK, call 5 A2 OK, call 6+ A3 503
        if (geminiCalls === 4) {
          return makeGeminiJsonResponse({
            summary: 'Update helper',
            clarity_score: 0.9,
            risk: 'low',
            acceptance_criteria: [{ id: 'AC1', given: 'Helper', when: 'called', then: 'returns true' }],
            affected_paths: [{ path: 'src/index.ts', action: 'modify', module: 'core', reason: 'Add helper' }],
            implementation_outline: ['Edit src/index.ts'],
            test_plan: ['Verify src/index.ts'],
            out_of_scope: ['None'],
          });
        }
        if (geminiCalls === 5) {
          return makeGeminiJsonResponse({
            implementation_summary: 'Updated src/index.ts',
            edits: [
              {
                path: 'src/index.ts',
                action: 'modify',
                content: 'export const ok = true;\nexport const healthy = () => ok;\n',
                summary: 'Add healthy helper',
              },
            ],
            tests_written: ['Verify healthy returns true'],
          });
        }
        return new Response(JSON.stringify({ error: { message: '503 QA model overloaded' } }), { status: 503 });
      }

      if (url.includes('api.groq.com/openai/v1/chat/completions')) {
        groqCalls += 1;
        const headers = new Headers(init?.headers);
        seenGroqAuthHeader = headers.get('authorization') || headers.get('Authorization') || '';
        if (groqCalls === 1) {
          return makeGroqJsonResponse({
            summary: 'Recovered A1 spec via Groq',
            clarity_score: 0.95,
            risk: 'low',
            acceptance_criteria: [{ id: 'AC1', given: 'API up', when: 'called', then: 'ok' }],
            affected_paths: [{ path: 'src/index.ts', action: 'modify', module: 'core', reason: 'Add helper' }],
            implementation_outline: ['Update src/index.ts'],
            test_plan: ['Unit test'],
            out_of_scope: ['None'],
          });
        }
        return makeGroqJsonResponse({
          verdict: 'PASS',
          summary: 'Recovered A3 QA review via Groq',
          checks_run: [{ name: 'diff-check', status: 'PASS', details: 'Verified helper logic' }],
          acceptance_criteria_results: [{ id: 'AC1', status: 'PASS', evidence: 'healthy helper present' }],
          defects: [],
        });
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
          projectKey: 'SW',
          name: 'Model Switch App',
          integrationConfig: {
            githubRepo: 'org/switch-app',
            workingBranch: 'dev',
            protectedBranch: 'main',
            aiProvider: 'gemini',
          },
        }),
      })
    );
    const project = (await projRes.json()).data.project;

    // Part A: A1 escalates on Gemini 503 -> switch to Groq + API key via /api/approvals/:id/decide
    await postProdTicket(
      new Request('http://localhost:3000/api/prod/tickets', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectId: project.id,
          ticketKey: 'SW-1',
          title: 'Add helper function',
          description: 'Export healthy helper',
          category: 'Small feature',
          risk: 'low',
          autoStart: false,
        }),
      })
    );
    for (let i = 0; i < 2; i++) {
      await postProdStep(
        new Request('http://localhost:3000/api/prod/tickets/SW-1/step', { method: 'POST' }),
        { params: { id: 'SW-1' } }
      );
    }

    const sw1Escalated = await getTicketDetail('tenant-msp-default', 'SW-1');
    expect(sw1Escalated?.ticket.state).toBe('ESCALATED');
    const escApr1 = sw1Escalated?.approvals.find((a) => a.approvalType === 'Escalation decision');
    expect(escApr1).toBeTruthy();

    const decideRes = await postApprovalDecide(
      new Request(`http://localhost:3000/api/approvals/${escApr1!.id}/decide`, {
        method: 'POST',
        headers: { ...SAME_ORIGIN_HEADERS, 'x-user-role': 'Admin' },
        body: JSON.stringify({
          decision: 'Approved',
          reason: 'Switched to Groq Llama after Gemini 503',
          retryState: 'ANALYZING',
          aiConfig: {
            aiProvider: 'groq',
            aiModel: 'llama-3.3-70b-versatile',
            aiApiKey: 'gsk_super_secret_switch_key_1234',
          },
        }),
      }),
      { params: { id: escApr1!.id } }
    );
    expect(decideRes.status).toBe(200);
    expect((await getTicketDetail('tenant-msp-default', 'SW-1'))?.ticket.state).toBe('ANALYZING');

    // Verify encrypted key stays masked in /api/prod/status
    const statusRes = await getProdStatus(new Request('http://localhost:3000/api/prod/status'));
    const statusText = await statusRes.text();
    expect(statusText).not.toContain('gsk_super_secret_switch_key_1234');
    const statusJson = JSON.parse(statusText);
    const updatedProj = statusJson.data.projects.find((p: { id: string }) => p.id === project.id);
    expect(updatedProj.integrationConfig.aiProvider).toBe('groq');
    expect(updatedProj.integrationConfig.aiModel).toBe('llama-3.3-70b-versatile');
    expect(updatedProj.integrationConfig.hasAiApiKey).toBe(true);

    // Next step runs A1 using newly configured Groq provider + API key
    await postProdStep(
      new Request('http://localhost:3000/api/prod/tickets/SW-1/step', { method: 'POST' }),
      { params: { id: 'SW-1' } }
    );
    expect(groqCalls).toBe(1);
    expect(seenGroqAuthHeader).toBe('Bearer gsk_super_secret_switch_key_1234');
    expect((await getTicketDetail('tenant-msp-default', 'SW-1'))?.ticket.state).toBe('READY_FOR_DEV');

    // Part B: Switch project back to gemini temporarily? Or create SW-2 on a Gemini project and test A3 503 -> /api/prod/tickets/:id/retry -> TESTING -> IN_REVIEW
    const proj2Res = await postProdProject(
      new Request('http://localhost:3000/api/prod/projects', {
        method: 'POST',
        headers: { ...SAME_ORIGIN_HEADERS, 'x-user-role': 'Admin' },
        body: JSON.stringify({
          projectKey: 'QA',
          name: 'QA Switch App',
          integrationConfig: {
            githubRepo: 'org/qa-switch-app',
            workingBranch: 'dev',
            protectedBranch: 'main',
            aiProvider: 'gemini',
          },
        }),
      })
    );
    const project2 = (await proj2Res.json()).data.project;

    await postProdTicket(
      new Request('http://localhost:3000/api/prod/tickets', {
        method: 'POST',
        headers: SAME_ORIGIN_HEADERS,
        body: JSON.stringify({
          projectId: project2.id,
          ticketKey: 'QA-1',
          title: 'Add healthy check helper',
          description: 'Export healthy helper',
          category: 'Small feature',
          risk: 'low',
          autoStart: false,
        }),
      })
    );

    // 6 steps: NEW -> ANALYZING -> READY_FOR_DEV -> DEVELOPING -> CI -> TESTING -> A3 hits 503 -> ESCALATED
    for (let i = 0; i < 6; i++) {
      await postProdStep(
        new Request('http://localhost:3000/api/prod/tickets/QA-1/step', { method: 'POST' }),
        { params: { id: 'QA-1' } }
      );
    }

    const qaEscalated = await getTicketDetail('tenant-msp-default', 'QA-1');
    expect(qaEscalated?.ticket.state).toBe('ESCALATED');
    expect(qaEscalated?.ticket.escalationSummary).toContain('A3');

    const retryRes = await postProdRetry(
      new Request('http://localhost:3000/api/prod/tickets/QA-1/retry', {
        method: 'POST',
        headers: { ...SAME_ORIGIN_HEADERS, 'x-user-role': 'Admin' },
        body: JSON.stringify({
          retryState: 'TESTING',
          reason: 'Retry QA with Groq',
          autoStart: false,
          aiConfig: {
            aiProvider: 'groq',
            aiModel: 'llama-3.3-70b-versatile',
            aiApiKey: 'gsk_qa_switch_secret_5678',
          },
        }),
      }),
      { params: { id: 'QA-1' } }
    );
    expect(retryRes.status).toBe(200);
    expect((await getTicketDetail('tenant-msp-default', 'QA-1'))?.ticket.state).toBe('TESTING');

    // Next step executes A3 cleanly using Groq without re-running A1/A2
    await postProdStep(
      new Request('http://localhost:3000/api/prod/tickets/QA-1/step', { method: 'POST' }),
      { params: { id: 'QA-1' } }
    );
    expect((await getTicketDetail('tenant-msp-default', 'QA-1'))?.ticket.state).toBe('IN_REVIEW');
  });

  it('refuses to commit docs/ai-changes/*.md or fake comments to a real GitHub repo when AI provider is none/unconfigured', async () => {
    const githubWrites: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const ghRes = handleBasicGithubGet(url, (init?.method || 'GET').toUpperCase(), githubWrites);
      if (ghRes) return ghRes;
      return new Response('Not found', { status: 404 });
    });

    process.env.GITHUB_TOKEN = 'test-gh-token';

    const projRes = await postProdProject(
      new Request('http://localhost:3000/api/prod/projects', {
        method: 'POST',
        headers: { ...SAME_ORIGIN_HEADERS, 'x-user-role': 'Admin' },
        body: JSON.stringify({
          projectKey: 'NOAI',
          name: 'No AI Configured App',
          integrationConfig: {
            githubRepo: 'adarshg2300/demo_ai_project',
            workingBranch: 'dev',
            protectedBranch: 'master',
            aiProvider: 'none',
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
          ticketKey: 'NOAI-1',
          title: 'Build project details screen',
          description: 'Implement dedicated details route and navigation button.',
          category: 'Small feature',
          risk: 'low',
          autoStart: false,
        }),
      })
    );

    for (let i = 0; i < 2; i++) {
      await postProdStep(
        new Request('http://localhost:3000/api/prod/tickets/NOAI-1/step', { method: 'POST' }),
        { params: { id: 'NOAI-1' } }
      );
    }

    const detail = await getTicketDetail('tenant-msp-default', 'NOAI-1');
    expect(detail?.ticket.state).toBe('ESCALATED');
    expect(detail?.ticket.escalationSummary).toContain('No AI provider or API key is configured');
    expect(detail?.contracts.filter((c) => c.contractKind === 'RequirementSpec')).toHaveLength(0);
    expect(githubWrites).toHaveLength(0);
  });

  it('repairs real-world LLM code-in-JSON syntax errors (raw newlines, regex/quote escapes, unescaped JSX quotes, prose {slug} before JSON, comments/trailing commas)', () => {
    // 1. Prose with {slug} before ```json fence + raw newlines + invalid regex/single-quote escapes + trailing comma
    const messyLlmResponse = [
      'I will update the /projects/{slug} route and {project.title} card:',
      '',
      '```json',
      '{',
      '  // A2 generated edits',
      '  "implementation_summary": "Created details page with slug regex",',
      '  "edits": [',
      '    {',
      '      "path": "src/lib/slug.ts",',
      '      "action": "create",',
      '      "content": "export function toSlug(s: string) {',
      "  const label = 'Don\\'t break';",
      '  return s.toLowerCase().replace(/\\s+/g, \'-\').replace(/[^a-z0-9\\-]/g, \'\');',
      '}",',
      '      "summary": "Add slug helper",',
      '    },',
      '  ],',
      '  "tests_written": ["slug normalizes spaces"],',
      '}',
      '```',
    ].join('\n');

    const res1 = extractJsonObject(messyLlmResponse);
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.data.implementation_summary).toBe('Created details page with slug regex');
      const edits = res1.data.edits as Array<{ path: string; content: string }>;
      expect(edits).toHaveLength(1);
      expect(edits[0].path).toBe('src/lib/slug.ts');
      expect(edits[0].content).toContain("Don\\'t break");
      expect(edits[0].content).toContain('/\\s+/g');
    }

    // 2. Unescaped interior JSX/TSX double quotes inside "content" (classic A2 JSON syntax failure)
    const unescapedJsxQuotes = [
      '{',
      '  "implementation_summary": "Add ProjectDetailsPage",',
      '  "edits": [',
      '    {',
      '      "path": "src/app/projects/[slug]/page.tsx",',
      '      "action": "create",',
      '      "content": "import Link from "next/link";\nexport default function Page() { return <main className="card">Hello "World"</main>; }",',
      '      "summary": "Create details page"',
      '    }',
      '  ],',
      '  "tests_written": ["renders details page"]',
      '}',
    ].join('\n');

    const res2 = extractJsonObject(unescapedJsxQuotes);
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      const edits = res2.data.edits as Array<{ path: string; content: string }>;
      expect(edits[0].content).toContain('import Link from "next/link";');
      expect(edits[0].content).toContain('<main className="card">');
    }

    // 3. Prose containing {project.title} before raw JSON (no fence)
    const proseWithBraces = 'Updating {project.title} now:\n{"verdict":"PASS","regression_check":"ok","failures":[]}';
    const res3 = extractJsonObject(proseWithBraces);
    expect(res3.ok).toBe(true);
    if (res3.ok) {
      expect(res3.data.verdict).toBe('PASS');
    }

    // 4. Preserves URLs (`https://...`) and code commas inside strings untouched
    const withUrlInString = '{"url": "https://example.com/a, } // not a comment", "ok": true,}';
    const res4 = extractJsonObject(withUrlInString);
    expect(res4.ok).toBe(true);
    if (res4.ok) {
      expect(res4.data.url).toBe('https://example.com/a, } // not a comment');
    }
  });

  it('filters Gemini thought parts, sets Anthropic temperature=0.2, preserves cumulative PR diff across loops, and reports truthful <80% coverage on FAIL TestReports', async () => {
    let geminiCalls = 0;
    const seenA3Prompts: string[] = [];
    const committedFiles: Record<string, string> = {
      'src/components/ProjectsSection.tsx': 'export function ProjectsSection() { return <div>Projects</div>; }\n',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();

      if (url.includes('api.github.com/repos/org/portfolio')) {
        if (url.includes('/git/trees/')) {
          return new Response(
            JSON.stringify({
              tree: Object.keys(committedFiles).map((path) => ({ path, type: 'blob' })),
            }),
            { status: 200 }
          );
        }
        if (method === 'GET' && url.includes('/contents/')) {
          const match = url.match(/\/contents\/([^?]+)\?ref=/);
          const filePath = match ? decodeURIComponent(match[1]) : '';
          if (committedFiles[filePath]) {
            return new Response(
              JSON.stringify({
                path: filePath,
                sha: `sha-${filePath}`,
                encoding: 'base64',
                content: Buffer.from(committedFiles[filePath], 'utf8').toString('base64'),
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
        }
        if (method === 'GET' && url.includes('/git/ref/heads/')) {
          return new Response(
            JSON.stringify({ object: { sha: 'base000000000000000000000000000000000000' } }),
            { status: 200 }
          );
        }
        if (method === 'POST' && url.endsWith('/git/refs')) {
          return new Response(JSON.stringify({ ref: 'refs/heads/ai/DAP-8' }), { status: 201 });
        }
        if (method === 'PUT' && url.includes('/contents/')) {
          const match = url.match(/\/contents\/(.+)$/);
          const filePath = match ? decodeURIComponent(match[1]) : '';
          const body = JSON.parse(String(init?.body || '{}')) as { content?: string };
          committedFiles[filePath] = Buffer.from(body.content || '', 'base64').toString('utf8');
          return new Response(
            JSON.stringify({ commit: { sha: `sha-${geminiCalls}-${filePath.length}` } }),
            { status: 200 }
          );
        }
        if (method === 'GET' && url.includes('/pulls?state=open')) {
          return new Response(
            JSON.stringify(geminiCalls > 2 ? [{ number: 5, html_url: 'https://github.com/org/portfolio/pull/5' }] : []),
            { status: 200 }
          );
        }
        if (method === 'POST' && url.endsWith('/pulls')) {
          return new Response(
            JSON.stringify({ number: 5, html_url: 'https://github.com/org/portfolio/pull/5' }),
            { status: 201 }
          );
        }
        if (method === 'PATCH' && url.includes('/pulls/5')) {
          return new Response(JSON.stringify({ number: 5 }), { status: 200 });
        }
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }

      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls += 1;
        const reqBody = JSON.parse(String(init?.body || '{}')) as {
          contents?: Array<{ parts?: Array<{ text?: string }> }>;
        };
        const userText = reqBody.contents?.[0]?.parts?.[0]?.text || '';

        // Call 1: A1 spec (with a Gemini thought part containing {slug} that MUST be filtered out!)
        if (geminiCalls === 1) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      { thought: true, text: 'Thinking about {slug} and {project.title}...' },
                      {
                        text: JSON.stringify({
                          summary: 'Add Project Details page and button',
                          clarity_score: 0.95,
                          risk: 'low',
                          acceptance_criteria: [
                            { id: 'AC1', given: 'Card visible', when: 'Click View Project', then: 'Navigates to details' },
                            { id: 'AC2', given: 'Details open', when: 'Click Back', then: 'Returns to projects' },
                          ],
                          affected_paths: [
                            { path: 'src/components/ProjectsSection.tsx', action: 'modify', module: 'components', reason: 'Add View Project button' },
                            { path: 'src/app/projects/[slug]/page.tsx', action: 'create', module: 'app', reason: 'Create details page' },
                          ],
                          implementation_outline: ['Update card', 'Create page'],
                          test_plan: ['Verify navigation'],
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

        // Call 2: A2 Loop 1 -> returns unescaped JSX quotes inside content (repaired automatically!)
        if (geminiCalls === 2) {
          const brokenJsonWithUnescapedJsx =
            '{"implementation_summary":"Added button and details page","edits":[{"path":"src/components/ProjectsSection.tsx","action":"modify","patches":[{"search":"return <div>Projects</div>;","replace":"return <div><a href="/projects/demo">View Project</a></div>;"}],"summary":"Add View Project button"},{"path":"src/app/projects/[slug]/page.tsx","action":"create","content":"export default function Details() { return <main className="page">Details</main>; }","summary":"Add details page"}],"tests_written":["View Project link renders"]}';
          return new Response(
            JSON.stringify({
              candidates: [{ finishReason: 'STOP', content: { parts: [{ text: brokenJsonWithUnescapedJsx }] } }],
            }),
            { status: 200 }
          );
        }

        // Call 3: A3 Loop 1 -> FAIL (missing Back button)
        if (geminiCalls === 3) {
          seenA3Prompts.push(userText);
          return makeGeminiJsonResponse({
            verdict: 'FAIL',
            regression_check: 'Back to Projects button missing on details page.',
            missing_tests: ['Back button navigation'],
            failures: [
              {
                test: 'AC2 Back Navigation',
                error: 'Missing Back to Projects link',
                file: 'src/app/projects/[slug]/page.tsx',
                likely_cause: 'Details page omitted back link',
                suggested_fix: 'Add Back to Projects link',
              },
            ],
          });
        }

        // Call 4: A2 Loop 2 -> patches ONLY the details page (not ProjectsSection.tsx!)
        if (geminiCalls === 4) {
          return makeGeminiJsonResponse({
            implementation_summary: 'Added Back to Projects link',
            edits: [
              {
                path: 'src/app/projects/[slug]/page.tsx',
                action: 'modify',
                patches: [
                  {
                    search: '<main className="page">Details</main>',
                    replace: '<main className="page">Details <a href="/">Back to Projects</a></main>',
                  },
                ],
                summary: 'Add Back link',
              },
            ],
            tests_written: ['Back link navigates home'],
          });
        }

        // Call 5: A3 Loop 2 -> MUST see BOTH ProjectsSection.tsx (from Loop 1) AND page.tsx (from Loop 2)!
        seenA3Prompts.push(userText);
        return makeGeminiJsonResponse({
          verdict: 'PASS',
          regression_check: 'All ACs verified across both files.',
          missing_tests: [],
          failures: [],
        });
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
          name: 'Portfolio',
          integrationConfig: {
            githubRepo: 'org/portfolio',
            workingBranch: 'dev',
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
          ticketKey: 'DAP-8',
          title: 'Create Project Details page',
          description: 'Add View Project and Back to Projects navigation.',
          category: 'Small feature',
          risk: 'low',
          targetBranch: 'dev',
          autoStart: false,
        }),
      })
    );

    // Loop 1: NEW -> ANALYZING -> READY_FOR_DEV -> DEVELOPING -> CI -> TESTING (FAIL)
    for (let i = 0; i < 6; i++) {
      const r = await postProdStep(
        new Request('http://localhost:3000/api/prod/tickets/DAP-8/step', { method: 'POST' }),
        { params: { id: 'DAP-8' } }
      );
      expect(r.status).toBe(200);
    }

    const afterFail = await getTicketDetail('tenant-msp-default', 'DAP-8');
    expect(afterFail?.ticket.state).toBe('TESTS_FAILED');
    const failReport = afterFail?.contracts.filter((c) => c.contractKind === 'TestReport')[0]?.payload as {
      verdict: string;
      changed_line_coverage: number;
      coverage_threshold: number;
    };
    expect(failReport.verdict).toBe('FAIL');
    // Must NOT falsely claim 85% coverage when FAIL!
    expect(failReport.changed_line_coverage).toBeLessThan(failReport.coverage_threshold);

    // Loop 2: TESTS_FAILED -> DEVELOPING -> CI -> TESTING (PASS)
    for (let i = 0; i < 4; i++) {
      const r = await postProdStep(
        new Request('http://localhost:3000/api/prod/tickets/DAP-8/step', { method: 'POST' }),
        { params: { id: 'DAP-8' } }
      );
      expect(r.status).toBe(200);
    }

    const afterPass = await getTicketDetail('tenant-msp-default', 'DAP-8');
    expect(afterPass?.ticket.state).toBe('IN_REVIEW');
    // Verify A3 in Loop 2 received BOTH files (cumulative PR diff), not just the single file modified in Loop 2!
    expect(seenA3Prompts[1]).toContain('src/components/ProjectsSection.tsx');
    expect(seenA3Prompts[1]).toContain('src/app/projects/[slug]/page.tsx');
  });
});
