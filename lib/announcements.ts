import announcementsData from "../data/announcements.json";

export type AnnouncementLocale = "zh-CN" | "zh-TW" | "en-US";
export type LocalizedText = Record<AnnouncementLocale, string>;
export type AnnouncementCategory = "version" | "notice" | "maintenance";

export type RawAnnouncementItem = {
  label?: string | LocalizedText;
  text: string | LocalizedText;
};

export type RawAnnouncementSection = {
  title: string | LocalizedText;
  items: RawAnnouncementItem[];
};

export type RawAnnouncement = {
  id: string;
  enabled?: boolean;
  category: AnnouncementCategory;
  badge?: string | LocalizedText;
  version?: string;
  publishedAt: string;
  startsAt?: string;
  expiresAt?: string;
  title: string | LocalizedText;
  summary: string | LocalizedText;
  sections: RawAnnouncementSection[];
  note?: string | LocalizedText;
};

export type AnnouncementItem = {
  label?: string;
  text: string;
};

export type AnnouncementSection = {
  title: string;
  items: AnnouncementItem[];
};

export type LocalizedAnnouncement = {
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

export type Announcement = LocalizedAnnouncement;

const DEFAULT_LOCALE: AnnouncementLocale = "zh-CN";

function pickText(value: string | LocalizedText, locale: AnnouncementLocale): string {
  if (typeof value === "string") return value;
  return value[locale] ?? value[DEFAULT_LOCALE] ?? value["en-US"] ?? "";
}

function pickOptionalText(value: string | LocalizedText | undefined, locale: AnnouncementLocale): string | undefined {
  return value === undefined ? undefined : pickText(value, locale);
}

export const RAW_ANNOUNCEMENTS: readonly RawAnnouncement[] = announcementsData.announcements as RawAnnouncement[];

const RAW_BY_ID = new Map(RAW_ANNOUNCEMENTS.map((entry) => [entry.id, entry]));

export function localizeAnnouncement(
  entry: RawAnnouncement | LocalizedAnnouncement,
  locale: AnnouncementLocale = DEFAULT_LOCALE,
): LocalizedAnnouncement {
  const source: RawAnnouncement =
    typeof entry.title === "string" ? (RAW_BY_ID.get(entry.id) ?? entry) : entry;
  return {
    id: source.id,
    ...(source.enabled !== undefined ? { enabled: source.enabled } : {}),
    category: source.category,
    ...(source.badge !== undefined ? { badge: pickOptionalText(source.badge, locale) } : {}),
    ...(source.version !== undefined ? { version: source.version } : {}),
    publishedAt: source.publishedAt,
    ...(source.startsAt !== undefined ? { startsAt: source.startsAt } : {}),
    ...(source.expiresAt !== undefined ? { expiresAt: source.expiresAt } : {}),
    title: pickText(source.title, locale),
    summary: pickText(source.summary, locale),
    sections: source.sections.map((section) => ({
      title: pickText(section.title, locale),
      items: section.items.map((item) => ({
        ...(item.label !== undefined ? { label: pickOptionalText(item.label, locale) } : {}),
        text: pickText(item.text, locale),
      })),
    })),
    ...(source.note !== undefined ? { note: pickOptionalText(source.note, locale) } : {}),
  };
}

export function getAnnouncements(locale: AnnouncementLocale = DEFAULT_LOCALE): LocalizedAnnouncement[] {
  return RAW_ANNOUNCEMENTS.map((entry) => localizeAnnouncement(entry, locale));
}

export const ANNOUNCEMENTS: readonly LocalizedAnnouncement[] = getAnnouncements(DEFAULT_LOCALE);

type AnnouncementWindow = {
  id: string;
  enabled?: boolean;
  startsAt?: string;
  expiresAt?: string;
};

function parseTime(value?: string): number | undefined {
  if (!value) return undefined;
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? undefined : timestamp;
}

/** 筛选当前处于启用状态且在生效时间窗口内的公告，保留配置文件里的顺序。 */
export function activeAnnouncements<T extends AnnouncementWindow>(list: readonly T[], now = Date.now()): T[] {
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
export function unreadAnnouncements<T extends AnnouncementWindow>(
  list: readonly T[],
  dismissedIds: readonly string[],
  now = Date.now(),
): T[] {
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
