export type DesktopUpdatePhase =
  | "idle"
  | "checking"
  | "current"
  | "available"
  | "downloading"
  | "verifying"
  | "ready"
  | "installing"
  | "error";

export type DesktopUpdateState = {
  phase: DesktopUpdatePhase | string;
  currentVersion?: string;
  version?: string;
  notes?: string;
  publishedAt?: string;
  staged?: boolean;
  error?: string;
  receivedBytes?: number;
  totalBytes?: number;
};

export type UpdatePromptInput = {
  update?: DesktopUpdateState;
  hydrated: boolean;
  announcementOpen: boolean;
  autoUpdate: boolean;
  ignoredVersion: string | null;
  snoozedVersion: string | null;
};

/** 判断是否应在发现新版本时自动弹出升级确认框。开启自动更新时不打断用户弹窗。 */
export function shouldAutoPromptUpdate({
  update,
  hydrated,
  announcementOpen,
  autoUpdate,
  ignoredVersion,
  snoozedVersion,
}: UpdatePromptInput): boolean {
  if (!hydrated || announcementOpen || autoUpdate || !update) return false;
  if (update.phase !== "available" && update.phase !== "ready") return false;
  const version = update.version?.trim();
  if (!version) return false;
  if (ignoredVersion && version === ignoredVersion.trim()) return false;
  if (snoozedVersion && version === snoozedVersion.trim()) return false;
  return true;
}

/** 将 `latest.json` 的更新说明按行拆成可展示条目，去掉常见列表前缀。 */
export function parseUpdateNotes(notes?: string | null): string[] {
  if (!notes) return [];
  return notes
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^[-*•]\s+/, "").trim())
    .filter(Boolean);
}

/** 格式化下载字节数（KB / MB）。 */
export function formatUpdateBytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.floor(bytes / 1024))} KB`;
}
