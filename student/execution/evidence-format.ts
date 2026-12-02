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

const IMPLEMENTATION_PREFIXES = ["实现内容：", "AI 代码实现分析："] as const;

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

    const implPrefix = IMPLEMENTATION_PREFIXES.find((prefix) => line.startsWith(prefix));
    if (implPrefix) {
      implementation = line.slice(implPrefix.length).trim() || null;
      continue;
    }
    if (line.startsWith("影响范围：")) {
      impact = line.slice("影响范围：".length).trim() || null;
      continue;
    }
    if (line.startsWith("验证说明：")) {
      verification = line.slice("验证说明：".length).trim() || null;
      continue;
    }
    if (line.startsWith("判断依据：")) {
      judgmentBasis = line.slice("判断依据：".length).trim() || null;
      continue;
    }
    if (line.startsWith("所属任务：")) {
      linkedTaskText = line.slice("所属任务：".length).trim() || null;
      continue;
    }
    if (line.startsWith("改动文件：")) {
      let rawFiles = line.slice("改动文件：".length).trim();
      const totalMatch = rawFiles.match(/\s*等\s*(\d+)\s*个文件$/);
      if (totalMatch) {
        changedFilesTotal = Number(totalMatch[1]);
        rawFiles = rawFiles.slice(0, totalMatch.index).trim();
      }
      changedFiles = rawFiles
        .split(/[、,，]/)
        .map((part) => part.trim())
        .filter(Boolean);
      continue;
    }
    if (line.startsWith("原提交：")) {
      originalCommit = line.slice("原提交：".length).trim() || null;
      if (originalCommit) {
        const structured = originalCommit.match(
          /^(.*?)\s*·\s*提交人[：:]\s*(.+?)\s*(?:[（(]([0-9a-f]{6,12})[）)])?$/i,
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
      }
      continue;
    }
    const authorOnly = line.match(
      /^提交人[：:]\s*(.+?)(?:\s*·\s*提交编号[：:]\s*([0-9a-f]{6,12}))?$/i,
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
