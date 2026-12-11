import announcementsData from "../data/announcements.json";

export type AnnouncementCategory = "version" | "notice" | "maintenance";

export type AnnouncementItem = {
  label?: string;
  text: string;
};

export type AnnouncementSection = {
  title: string;
  items: AnnouncementItem[];
};

export type Announcement = {
  id: string;
  enabled?: boolean;
  category: AnnouncementCategory;
  badge?: string;
  version?: string;
  publishedAt: string;
  startsAt?: string;
  expiresAt?: string;
  title: string;
  summary: string;
  sections: AnnouncementSection[];
  note?: string;
};

export const ANNOUNCEMENTS: readonly Announcement[] = announcementsData.announcements as Announcement[];

function parseTime(value?: string): number | undefined {
  if (!value) return undefined;
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? undefined : timestamp;
}

/** 筛选当前处于启用状态且在生效时间窗口内的公告，保留配置文件里的顺序。 */
export function activeAnnouncements(list: readonly Announcement[], now = Date.now()): Announcement[] {
  return list.filter((entry) => {
    if (entry.enabled === false) return false;
    const startsAt = parseTime(entry.startsAt);
    if (startsAt !== undefined && now < startsAt) return false;
    const expiresAt = parseTime(entry.expiresAt);
    if (expiresAt !== undefined && now >= expiresAt) return false;
    return true;
  });
}

/** 返回尚未被勾选「下次不再提示」的有效公告，用于启动时自动弹出。 */
export function unreadAnnouncements(
  list: readonly Announcement[],
  dismissedIds: readonly string[],
  now = Date.now(),
): Announcement[] {
  const dismissed = new Set(dismissedIds);
  return activeAnnouncements(list, now).filter((entry) => !dismissed.has(entry.id));
}

/** 根据「下次不再提示」复选框状态，更新已忽略公告的 ID 列表。 */
export function nextDismissedIds(
  currentIds: readonly string[],
  announcementId: string,
  dismissed: boolean,
): string[] {
  const seen = new Set<string>();
  const next: string[] = [];
  for (const id of currentIds) {
    if (!id || seen.has(id)) continue;
    if (!dismissed && id === announcementId) continue;
    seen.add(id);
    next.push(id);
  }
  if (dismissed && announcementId && !seen.has(announcementId)) {
    next.push(announcementId);
  }
  return next;
}
