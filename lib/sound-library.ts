import type { BaseOverlay, FilterRule, PresetSound, UnifiedSoundEntry } from "./types";

/** 音效文件定名时用得到的部分。 */
export type SoundFile = { name: string; size: number };

/** 后端已存盘音频文件的轻量元数据。 */
export type StoredSoundMeta = { size: number; missing?: boolean };

/** 音效下拉选项：已存盘未加载到内存的音频 `file` 为空，`size` 为磁盘字节数。 */
export type CustomSoundOption<T extends SoundFile = SoundFile> = {
  fileName: string;
  file?: T;
  size: number;
};

/** 编辑器内存里按文件名存放音效库音频的键前缀，使未绑定到规则的音频也出现在自定义音效下拉里。 */
export const LIBRARY_SOUND_PREFIX = "@library:";

export const librarySoundKey = (fileName: string): string => LIBRARY_SOUND_PREFIX + fileName;
export const isLibrarySoundKey = (key: string): boolean => key.startsWith(LIBRARY_SOUND_PREFIX);
export const librarySoundName = (key: string): string => key.slice(LIBRARY_SOUND_PREFIX.length);

/** 按条目 ID 或方案音效库文件名查找对应的自定义音频文件。 */
export function resolveCustomSoundFile<T extends SoundFile>(
  files: Record<string, T>,
  id: string,
  sound?: PresetSound,
): T | undefined {
  if (sound?.type !== "custom") return undefined;
  return files[id] ?? files[librarySoundKey(sound.fileName)];
}

/** 判断自定义音效是否存在可用音频（内存中已加载或后端音效库存在未缺失记录）。 */
export function hasCustomSound<T extends SoundFile>(
  files: Record<string, T>,
  storedMeta: Record<string, StoredSoundMeta> | undefined,
  id: string,
  sound?: PresetSound,
): boolean {
  if (sound?.type !== "custom") return false;
  if (resolveCustomSoundFile(files, id, sound)) return true;
  const meta = storedMeta?.[sound.fileName];
  return Boolean(meta && !meta.missing);
}

/** 过滤器里能用的音效文件名：字母、数字和 `._-`，其余字符换成下划线。 */
export function safeSoundName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_");
}

/** 方案里各条规则、修改、自定义音效和音效库中的自定义音频，按文件名去重；各处音效下拉都可以直接选。 */
export function customSoundOptions<T extends SoundFile>(
  rules: FilterRule[],
  files: Record<string, T>,
  overlays: BaseOverlay[] = [],
  unifiedEntries: UnifiedSoundEntry[] = [],
  storedMeta?: Record<string, StoredSoundMeta>,
): Array<CustomSoundOption<T>> {
  const options = new Map<string, CustomSoundOption<T>>();
  const used = [
    ...rules.map((rule) => ({ id: rule.id, sound: rule.baselineEffectItemId ? undefined : rule.effects.sound })),
    ...overlays.map((overlay) => ({ id: overlay.id, sound: overlay.effects.sound })),
    ...unifiedEntries.map((entry) => ({ id: entry.id, sound: entry.muted ? undefined : entry.sound })),
  ];
  for (const { id, sound } of used) {
    if (sound?.type !== "custom" || options.has(sound.fileName)) continue;
    const file = resolveCustomSoundFile(files, id, sound);
    if (file) {
      options.set(sound.fileName, { fileName: sound.fileName, file, size: file.size });
    } else {
      const meta = storedMeta?.[sound.fileName];
      if (meta && !meta.missing) {
        options.set(sound.fileName, { fileName: sound.fileName, size: meta.size });
      }
    }
  }
  for (const [key, file] of Object.entries(files)) {
    if (!isLibrarySoundKey(key) || !file) continue;
    const fileName = librarySoundName(key);
    if (fileName && !options.has(fileName)) {
      options.set(fileName, { fileName, file, size: file.size });
    }
  }
  if (storedMeta) {
    for (const [fileName, meta] of Object.entries(storedMeta)) {
      if (!meta.missing && !options.has(fileName)) {
        options.set(fileName, { fileName, size: meta.size });
      }
    }
  }
  return [...options.values()];
}

/** 新选的音效文件在方案里的名字：和已有音效同名同大小时是同一个文件，沿用这个名字；同名但大小不同时在扩展名前加序号。 */
export function customSoundFileName(
  file: SoundFile,
  existing: Array<{ fileName: string; file?: SoundFile; size?: number }>,
): string {
  const base = safeSoundName(file.name);
  const clash = existing.find((option) => option.fileName === base);
  const clashSize = clash?.file?.size ?? clash?.size;
  if (!clash || clashSize === file.size) return base;
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const extension = dot > 0 ? base.slice(dot) : "";
  let index = 2;
  while (existing.some((option) => option.fileName === `${stem}-${index}${extension}`)) index += 1;
  return `${stem}-${index}${extension}`;
}
