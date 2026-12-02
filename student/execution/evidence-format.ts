export type ParsedEvidenceDetails = {
  commitTag: string | null;
  implementation: string | null;
  impact: string | null;
  verification: string | null;
  judgmentBasis: string | null;
  linkedTaskText: string | null;
  changedFiles: string[];
  changedFilesTotal: number | null;
  originalCommit: string | null;
  originalCommitTitle: string | null;
  commitAuthor: string | null;
  otherLines: string[];
};

const IMPLEMENTATION_PREFIXES = [
  "实现内容：",
  "AI 代码实现分析：",
  "Implementation:",
  "AI Code Analysis:",
] as const;

function stripPrefix(line: string, prefixes: readonly string[]): string | null {
  for (const prefix of prefixes) {
    if (line.startsWith(prefix)) return line.slice(prefix.length).trim() || null;
  }
  return null;
}

/** Parses structured AI/GitHub/Feishu/file metadata lines from evidence descriptions for localized display. */
export function parseEvidenceDetails(
  title: string,
  description: string | null | undefined,
): ParsedEvidenceDetails {
  const titleMatch = title.match(/^\[([0-9a-f]{6,12})\]/i);
  let commitTag = titleMatch ? titleMatch[1] : null;
  let implementation: string | null = null;
  let impact: string | null = null;
  let verification: string | null = null;
  let judgmentBasis: string | null = null;
  let linkedTaskText: string | null = null;
  let changedFiles: string[] = [];
  let changedFilesTotal: number | null = null;
  let originalCommit: string | null = null;
  let originalCommitTitle: string | null = null;
  let commitAuthor: string | null = null;
  const otherLines: string[] = [];

  for (const rawLine of (description ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const impl = stripPrefix(line, IMPLEMENTATION_PREFIXES);
    if (impl !== null) {
      implementation = impl;
      continue;
    }
    const imp = stripPrefix(line, ["影响范围：", "Impact scope:", "Impact:"]);
    if (imp !== null) {
      impact = imp;
      continue;
    }
    const ver = stripPrefix(line, ["验证说明：", "Verification note:", "Verification:"]);
    if (ver !== null) {
      verification = ver;
      continue;
    }
    const basis = stripPrefix(line, ["判断依据：", "Reasoning:"]);
    if (basis !== null) {
      judgmentBasis = basis;
      continue;
    }
    const task = stripPrefix(line, ["所属任务：", "Task:"]);
    if (task !== null) {
      linkedTaskText = task;
      continue;
    }
    const rawFilesVal = stripPrefix(line, ["改动文件：", "Changed files:"]);
    if (rawFilesVal !== null) {
      let rawFiles = rawFilesVal;
      const totalMatch = rawFiles.match(
        /(?:\s*等\s*(\d+)\s*个文件|\s*\((\d+)\s+files?\s+total\)|\s+and\s+(\d+)\s+more\s+files?)$/i,
      );
      if (totalMatch) {
        const parsedCount = Number(totalMatch[1] || totalMatch[2] || totalMatch[3]);
        if (Number.isFinite(parsedCount)) {
          changedFilesTotal = totalMatch[3] ? parsedCount : parsedCount;
        }
        rawFiles = rawFiles.slice(0, totalMatch.index).trim();
      }
      changedFiles = rawFiles
        .split(/[、,，]/)
        .map((part) => part.trim())
        .filter(Boolean);
      if (totalMatch?.[3] && changedFilesTotal !== null) {
        changedFilesTotal = changedFiles.length + changedFilesTotal;
      }
      continue;
    }
    const rawOrig = stripPrefix(line, ["原提交：", "Original commit:"]);
    if (rawOrig !== null) {
      originalCommit = rawOrig;
      const structured = originalCommit.match(
        /^(.*?)\s*·\s*(?:提交人|Author)[：:]\s*(.+?)\s*(?:[（(]([0-9a-f]{6,12})[）)])?$/i,
      );
      if (structured) {
        originalCommitTitle = structured[1].trim() || null;
        commitAuthor = structured[2].trim() || null;
        if (!commitTag && structured[3]) commitTag = structured[3];
      } else {
        originalCommitTitle = originalCommit;
        const hashMatch = originalCommit.match(/[（(]([0-9a-f]{6,12})[）)]/i);
        if (!commitTag && hashMatch) commitTag = hashMatch[1];
      }
      continue;
    }
    const authorOnly = line.match(
      /^(?:提交人|Author)[：:]\s*(.+?)(?:\s*·\s*(?:提交编号|Commit)[：:]\s*([0-9a-f]{6,12}))?$/i,
    );
    if (authorOnly) {
      commitAuthor = authorOnly[1].trim() || null;
      if (!commitTag && authorOnly[2]) commitTag = authorOnly[2];
      continue;
    }
    otherLines.push(line);
  }

  return {
    commitTag,
    implementation,
    impact,
    verification,
    judgmentBasis,
    linkedTaskText,
    changedFiles,
    changedFilesTotal,
    originalCommit,
    originalCommitTitle,
    commitAuthor,
    otherLines,
  };
}
