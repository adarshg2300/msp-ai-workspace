export interface AdfNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>;
  content?: AdfNode[];
}

function renderAdfInline(nodes?: AdfNode[]): string {
  if (!Array.isArray(nodes)) return '';
  return nodes
    .map((node) => {
      if (!node || typeof node !== 'object') return '';
      switch (node.type) {
        case 'text': {
          let text = typeof node.text === 'string' ? node.text : '';
          const marks = Array.isArray(node.marks) ? node.marks : [];
          for (const mark of marks) {
            if (mark?.type === 'code' && text && !text.includes('`')) {
              text = `\`${text}\``;
            } else if (
              mark?.type === 'link' &&
              typeof mark.attrs?.href === 'string' &&
              mark.attrs.href &&
              !text.includes(mark.attrs.href)
            ) {
              text = text ? `${text} (${mark.attrs.href})` : mark.attrs.href;
            }
          }
          return text;
        }
        case 'hardBreak':
          return '\n';
        case 'mention':
          return typeof node.attrs?.text === 'string' ? node.attrs.text : '@user';
        case 'emoji':
          return typeof node.attrs?.shortName === 'string' ? node.attrs.shortName : '';
        case 'inlineCard':
          return typeof node.attrs?.url === 'string' ? node.attrs.url : '';
        default:
          return Array.isArray(node.content) ? renderAdfInline(node.content) : '';
      }
    })
    .join('');
}

function renderListItems(items: AdfNode[] | undefined, ordered: boolean, indent = ''): string[] {
  if (!Array.isArray(items)) return [];
  const lines: string[] = [];
  items.forEach((item, index) => {
    if (!item || item.type !== 'listItem') return;
    const prefix = ordered ? `${index + 1}. ` : '- ';
    const blocks = renderAdfBlocks(item.content, `${indent}  `);
    if (blocks.length === 0) return;

    const firstLines = blocks[0].split('\n');
    lines.push(`${indent}${prefix}${firstLines[0]}`);
    for (const extra of firstLines.slice(1)) {
      lines.push(`${indent}  ${extra}`);
    }
    for (const subBlock of blocks.slice(1)) {
      for (const subLine of subBlock.split('\n')) {
        lines.push(subLine.startsWith(indent) ? subLine : `${indent}  ${subLine}`);
      }
    }
  });
  return lines;
}

function renderAdfBlocks(nodes?: AdfNode[], listIndent = ''): string[] {
  if (!Array.isArray(nodes)) return [];
  const blocks: string[] = [];

  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    switch (node.type) {
      case 'paragraph': {
        const txt = renderAdfInline(node.content).trim();
        if (txt) blocks.push(txt);
        break;
      }
      case 'heading': {
        const levelNum = Number(node.attrs?.level ?? 2);
        const level = Number.isInteger(levelNum) && levelNum >= 1 && levelNum <= 6 ? levelNum : 2;
        const txt = renderAdfInline(node.content).trim();
        if (txt) blocks.push(`${'#'.repeat(level)} ${txt}`);
        break;
      }
      case 'bulletList': {
        const lines = renderListItems(node.content, false, listIndent);
        if (lines.length > 0) blocks.push(lines.join('\n'));
        break;
      }
      case 'orderedList': {
        const lines = renderListItems(node.content, true, listIndent);
        if (lines.length > 0) blocks.push(lines.join('\n'));
        break;
      }
      case 'codeBlock': {
        const lang = typeof node.attrs?.language === 'string' ? node.attrs.language.trim() : '';
        const code = renderAdfInline(node.content);
        blocks.push(`\`\`\`${lang}\n${code}\n\`\`\``);
        break;
      }
      case 'blockquote': {
        const inner = renderAdfBlocks(node.content).join('\n');
        if (inner) {
          blocks.push(
            inner
              .split('\n')
              .map((l) => `> ${l}`)
              .join('\n')
          );
        }
        break;
      }
      case 'rule':
        blocks.push('---');
        break;
      case 'table': {
        const rows = Array.isArray(node.content) ? node.content : [];
        const rowLines = rows
          .map((row) => {
            const cells = Array.isArray(row.content) ? row.content : [];
            return cells
              .map((cell) => renderAdfBlocks(cell.content).join(' ').replace(/\n+/g, ' ').trim())
              .filter(Boolean)
              .join(' | ');
          })
          .filter(Boolean);
        if (rowLines.length > 0) blocks.push(rowLines.join('\n'));
        break;
      }
      default: {
        if (Array.isArray(node.content)) {
          const nested = renderAdfBlocks(node.content, listIndent);
          blocks.push(...nested);
        } else if (typeof node.text === 'string' && node.text.trim()) {
          blocks.push(node.text.trim());
        }
      }
    }
  }

  return blocks;
}

/**
 * Converts Jira plain text or Atlassian Document Format (ADF) JSON into clean Markdown
 * without corrupting quoted strings or stripping structural line breaks and lists.
 */
export function parseJiraDescription(desc: unknown, fallback = ''): string {
  if (typeof desc === 'string' && desc.trim()) {
    return desc.trim();
  }
  if (desc && typeof desc === 'object') {
    const blocks = renderAdfBlocks((desc as AdfNode).content);
    const rendered = blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
    if (rendered) return rendered;

    // Fallback recursive text collection if non-standard object shape
    const collected: string[] = [];
    const visit = (value: unknown): void => {
      if (!value || typeof value !== 'object') return;
      if (Array.isArray(value)) {
        value.forEach(visit);
        return;
      }
      const rec = value as Record<string, unknown>;
      if (typeof rec.text === 'string' && rec.text) {
        collected.push(rec.text);
      }
      if (Array.isArray(rec.content)) {
        rec.content.forEach(visit);
      }
    };
    visit(desc);
    const joined = collected.join(' ').trim();
    if (joined) return joined;
  }
  return fallback;
}

function normalizeSectionHeader(line: string): string {
  return line
    .trim()
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[*_`\s]+|[*_`\s:]+$/g, '')
    .toLowerCase();
}

/**
 * Extracts structured `expectedBehaviour` and `rawAcceptanceCriteria` sections from a
 * Jira issue description when QA engineers include them.
 */
export function extractJiraRequirementSections(descriptionText: string): {
  description: string;
  expectedBehaviour: string;
  rawAcceptanceCriteria: string[];
} {
  const clean = descriptionText.trim();
  if (!clean) {
    return { description: '', expectedBehaviour: '', rawAcceptanceCriteria: [] };
  }

  const lines = clean.split(/\r?\n/);
  let currentSection: 'other' | 'expected' | 'ac' = 'other';
  const expectedLines: string[] = [];
  const acLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const header = normalizeSectionHeader(trimmed);

    if (
      header === 'expected behavior' ||
      header === 'expected behaviour' ||
      header.startsWith('expected behavior:') ||
      header.startsWith('expected behaviour:')
    ) {
      currentSection = 'expected';
      const inlineRest = trimmed.replace(/^#{1,6}\s*/, '').replace(/^[*_\s]*expected behaviou?r[*_\s]*:?\s*/i, '').trim();
      if (inlineRest) expectedLines.push(inlineRest);
      continue;
    }

    if (header === 'acceptance criteria' || header.startsWith('acceptance criteria:')) {
      currentSection = 'ac';
      const inlineRest = trimmed.replace(/^#{1,6}\s*/, '').replace(/^[*_\s]*acceptance criteria[*_\s]*:?\s*/i, '').trim();
      if (inlineRest) acLines.push(inlineRest);
      continue;
    }

    if (
      /^#{1,6}\s+/.test(trimmed) ||
      /^(overview|description|context|notes|background|out of scope)\s*:$/i.test(header)
    ) {
      currentSection = 'other';
      continue;
    }

    if (currentSection === 'expected' && trimmed) {
      expectedLines.push(trimmed);
    } else if (currentSection === 'ac' && trimmed) {
      acLines.push(trimmed);
    }
  }

  const rawAcceptanceCriteria = acLines
    .map((line) => line.replace(/^(?:[-*•]|\d+[.)]|\[[ xX]?\])\s*/, '').trim())
    .filter((line) => line.length > 0 && !/^\s*[-*•]+\s*$/.test(line));

  return {
    description: clean,
    expectedBehaviour: expectedLines.join('\n').trim(),
    rawAcceptanceCriteria,
  };
}
