"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Coins,
  FileArchive,
  Gem,
  Layers,
  Package,
  PackagePlus,
  Plus,
  SearchX,
  Shield,
  Sparkles,
  Trash2,
  TriangleAlert,
  Upload,
} from "lucide-react";

import { cn } from "../../../lib/cn";
import type { CatalogBootstrapItem, CatalogBootstrapNode } from "../../../lib/desktop";
import { customSoundOptions, hasCustomSound, resolveCustomSoundFile } from "../../../lib/sound-library";
import type { BaseFilter, Locale, PresetSound, UnifiedSoundEntry } from "../../../lib/types";
import { useI18n } from "../../hooks/use-i18n";
import {
  catalogGroupLabel,
  catalogItemLabel,
  collectNodeItemIds,
  filterBootstrapItems,
  findCatalogNode,
  profileVersionKey,
} from "../../state/catalog-view";
import { POPULAR_CURRENCY_PRESETS } from "../../state/editor";
import { useAppStore } from "../../state/store";
import { CachedItemImage } from "../cached-item-image";
import { SoundPreviewButton } from "../sound-preview";
import { Badge, StatusDot } from "../ui/badge";
import { Button, buttonVariants, IconButton } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { ConfirmDialog } from "../ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { EmptyState } from "../ui/empty-state";
import { Input, SearchInput } from "../ui/input";
import { CollapsiblePanel } from "../ui/panel";
import { Select, type SelectGroup } from "../ui/select";
import { Switch } from "../ui/switch";
import { toast } from "../ui/toast";
import { Tooltip } from "../ui/tooltip";

const MUTE_VALUE = "__mute";
const PICK_FILE = "__pick";
const CUSTOM_PREFIX = "custom:";
const BASELINE_PREFIX = "baseline:";
const BUILTIN_PREFIX = "builtin:";

const PICKER_ROW_HEIGHT = 54;
const PICKER_ROW_GAP = 8;

/** 滚动到编辑器的自定义音效模块。 */
export function scrollToSoundsModule() {
  window.requestAnimationFrame(() => {
    document.getElementById("module-sounds")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function SmallItemGlyph({ item, size = 20 }: { item?: CatalogBootstrapItem; size?: number }) {
  const [failed, setFailed] = useState(false);
  const group = item?.categoryPath[0];
  const Icon = group === "gems" ? Gem : group === "equipment" || group === "uniques" ? Shield : Coins;
  if (item?.icon && !failed) {
    return (
      <CachedItemImage
        src={item.icon}
        alt=""
        width={size}
        height={size}
        className="object-contain"
        onError={() => setFailed(true)}
      />
    );
  }
  return <Icon aria-hidden="true" className="size-3.5 text-ink-muted" />;
}

type PickerState =
  | { mode: "add" }
  | { mode: "edit"; entryId: string; initialIds: string[] };

type TreeRow = { node: CatalogBootstrapNode; depth: number; open: boolean };

/** 自定义音效专用的物品选择对话框：默认定位在「通货」分类，标注其他条目已配置的物品，支持多选逐条添加或合并为同一条。 */
function UnifiedSoundItemPickerDialog({
  pickerState,
  assignedElsewhere,
  onClose,
  onSubmitAdd,
  onSubmitEdit,
}: {
  pickerState: PickerState;
  assignedElsewhere: Set<string>;
  onClose: () => void;
  onSubmitAdd: (itemIds: string[], grouped: boolean) => void;
  onSubmitEdit: (entryId: string, itemIds: string[]) => void;
}) {
  const { t, catalogLocale } = useI18n();
  const versionKey = useAppStore((state) => profileVersionKey(state.profile));
  const catalogView = useAppStore((state) => state.catalogViews[versionKey]);
  const tree = catalogView?.categoryTree;

  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    pickerState.mode === "edit" ? [...pickerState.initialIds] : [],
  );
  const [grouped, setGrouped] = useState(false);
  const [activePath, setActivePath] = useState<string[]>(() =>
    pickerState.mode === "edit" ? [] : tree?.children.some((node) => node.key === "currency") ? ["currency"] : [],
  );
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(["currency"]));
  const [search, setSearch] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(2);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      setColumns(entry.contentRect.width >= 460 ? 2 : 1);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const currentNode = useMemo(() => (tree ? findCatalogNode(tree, activePath) ?? tree : undefined), [tree, activePath]);
  const scopeItems = useMemo(() => {
    if (!catalogView) return [];
    if (selectedOnly) return catalogView.pickerItems.filter((item) => selectedSet.has(item.id));
    return collectNodeItemIds(currentNode)
      .map((id) => catalogView.itemsById.get(id))
      .filter((item): item is CatalogBootstrapItem => Boolean(item));
  }, [selectedOnly, catalogView, selectedSet, currentNode]);
  const visibleItems = useMemo(() => filterBootstrapItems(scopeItems, search), [scopeItems, search]);

  const treeRows = useMemo(() => {
    const rows: TreeRow[] = [];
    if (!tree) return rows;
    const walk = (nodes: CatalogBootstrapNode[], depth: number) => {
      for (const node of nodes) {
        const key = node.path.join("/");
        const isOpen = expanded.has(key);
        rows.push({ node, depth, open: isOpen });
        if (isOpen && node.children.length) walk(node.children, depth + 1);
      }
    };
    walk(tree.children, 0);
    return rows;
  }, [tree, expanded]);

  const virtualizer = useVirtualizer({
    count: visibleItems.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => PICKER_ROW_HEIGHT + PICKER_ROW_GAP,
    lanes: columns,
    overscan: 8,
  });

  function toggleId(id: string) {
    if (pickerState.mode === "add" && assignedElsewhere.has(id)) return;
    setSelectedIds((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  }

  function selectAllVisible() {
    const additions = visibleItems
      .map((item) => item.id)
      .filter((id) => !(pickerState.mode === "add" && assignedElsewhere.has(id)));
    setSelectedIds((current) => [...new Set([...current, ...additions])]);
  }

  function clearVisible() {
    const visibleSet = new Set(visibleItems.map((item) => item.id));
    setSelectedIds((current) => current.filter((id) => !visibleSet.has(id)));
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="xl"
      title={pickerState.mode === "add" ? t("editor.unifiedSound.pickerAddTitle") : t("editor.unifiedSound.pickerEditTitle")}
      description={
        pickerState.mode === "add"
          ? t("editor.unifiedSound.pickerAddDesc")
          : t("editor.unifiedSound.pickerEditDesc")
      }
      footer={
        <>
          <div className="mr-auto flex flex-wrap items-center gap-4">
            <span className="text-xs text-ink-muted">
              {t("editor.picker.selectedFooter", { count: selectedIds.length })}
            </span>
            {pickerState.mode === "add" && selectedIds.length > 1 && (
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink">
                <Checkbox checked={grouped} onCheckedChange={(next) => setGrouped(next === true)} />
                <span>{t("editor.unifiedSound.groupItemsSwitch")}</span>
              </label>
            )}
          </div>
          <Button onClick={onClose}>{t("common.actions.cancel")}</Button>
          <Button
            variant="primary"
            disabled={selectedIds.length === 0}
            onClick={() => {
              if (pickerState.mode === "add") onSubmitAdd(selectedIds, grouped);
              else onSubmitEdit(pickerState.entryId, selectedIds);
              onClose();
            }}
          >
            {pickerState.mode === "add" ? t("editor.unifiedSound.confirmAdd", { count: selectedIds.length }) : t("editor.picker.done")}
          </Button>
        </>
      }
    >
      <div className="grid h-[62dvh] min-h-[22rem] gap-3 sm:grid-cols-[13.5rem_minmax(0,1fr)]">
        <nav
          aria-label={t("editor.picker.categoriesNav")}
          className="overflow-y-auto overscroll-contain rounded-md border border-line bg-surface p-1.5 [scrollbar-gutter:stable]"
        >
          <button
            type="button"
            onClick={() => {
              setSelectedOnly(false);
              setActivePath([]);
            }}
            className={cn(
              "flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors",
              !selectedOnly && activePath.length === 0
                ? "bg-gold/12 font-semibold text-gold-bright"
                : "text-ink-muted hover:bg-surface-2 hover:text-ink",
            )}
          >
            <Layers aria-hidden="true" className="size-4 shrink-0" />
            <span className="truncate">{t("editor.picker.allCategories")}</span>
          </button>
          <ul className="mt-1 space-y-0.5">
            {treeRows.map(({ node, depth, open }) => {
              const key = node.path.join("/");
              const isSelected = !selectedOnly && activePath.join("/") === key;
              const label = catalogGroupLabel(catalogView, node.path, catalogLocale as Locale);
              const iconSrc = node.icon;
              return (
                <li key={key} className="flex items-center" style={{ paddingLeft: depth * 12 }}>
                  {node.children.length > 0 ? (
                    <button
                      type="button"
                      aria-label={t(open ? "editor.picker.collapse" : "editor.picker.expand", { name: label })}
                      onClick={() =>
                        setExpanded((prev) => {
                          const next = new Set(prev);
                          if (next.has(key)) next.delete(key);
                          else next.add(key);
                          return next;
                        })
                      }
                      className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-sm text-ink-faint hover:text-ink"
                    >
                      {open ? <ChevronDown aria-hidden="true" className="size-3.5" /> : <ChevronRight aria-hidden="true" className="size-3.5" />}
                    </button>
                  ) : (
                    <span className="size-6 shrink-0" />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedOnly(false);
                      setActivePath(node.path);
                    }}
                    className={cn(
                      "flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 py-1 text-left text-xs transition-colors",
                      isSelected ? "bg-gold/12 font-semibold text-gold-bright" : "text-ink hover:bg-surface-2",
                    )}
                  >
                    <span className="grid size-4 shrink-0 place-items-center">
                      {iconSrc ? (
                        <CachedItemImage src={iconSrc} alt="" width={16} height={16} className="size-4 object-contain" />
                      ) : (
                        <Package aria-hidden="true" className="size-3.5 text-ink-muted" />
                      )}
                    </span>
                    <span className="truncate">{label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="flex min-h-0 min-w-0 flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              className="min-w-0 flex-1 basis-44"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              aria-label={t("editor.picker.searchAria")}
              placeholder={t("editor.picker.searchPlaceholder")}
            />
            <Button
              size="sm"
              variant={selectedOnly ? "primary" : "secondary"}
              onClick={() => setSelectedOnly((current) => !current)}
            >
              {t("editor.picker.selectedCount", { count: selectedIds.length })}
            </Button>
            <Button size="sm" variant="ghost" disabled={!visibleItems.length} onClick={selectAllVisible}>
              {search ? t("editor.picker.selectAllSearch") : t("editor.picker.selectAllCategory")}
            </Button>
            <Button size="sm" variant="ghost" disabled={!selectedIds.length} onClick={clearVisible}>
              {t("editor.picker.clearSelected")}
            </Button>
          </div>

          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1 [scrollbar-gutter:stable]"
          >
            {visibleItems.length > 0 ? (
              <div style={{ height: virtualizer.getTotalSize(), position: "relative", width: "100%" }}>
                {virtualizer.getVirtualItems().map((row) => {
                  const item = visibleItems[row.index];
                  if (!item) return null;
                  const checked = selectedSet.has(item.id);
                  const locked = pickerState.mode === "add" && assignedElsewhere.has(item.id);
                  const label = catalogItemLabel(item, catalogLocale);
                  return (
                    <div
                      key={item.id}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        height: PICKER_ROW_HEIGHT,
                        transform: `translateY(${row.start}px)`,
                        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                      }}
                      className="pointer-events-none grid gap-2 pr-1"
                    >
                      <div style={{ gridColumn: row.lane + 1 }} className="pointer-events-auto h-full">
                        <button
                          type="button"
                          disabled={locked}
                          aria-pressed={checked}
                          onClick={() => toggleId(item.id)}
                          className={cn(
                            "flex h-full w-full items-center gap-2.5 rounded-md border px-2.5 py-1.5 text-left transition-colors duration-150",
                            locked
                              ? "cursor-not-allowed border-line/50 bg-bg/50 opacity-55"
                              : checked
                                ? "cursor-pointer border-gold/60 bg-gold/8"
                                : "cursor-pointer border-line bg-surface hover:border-line-strong hover:bg-surface-2",
                          )}
                        >
                          <span className="grid size-9 shrink-0 place-items-center rounded border border-line/60 bg-surface-2">
                            <SmallItemGlyph item={item} size={28} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className={cn("block truncate text-xs font-medium", checked ? "text-gold-bright" : "text-ink")} title={label}>
                              {label}
                            </span>
                            {label !== item.name && (
                              <span className="block truncate text-xs text-ink-muted" title={item.name}>
                                {item.name}
                              </span>
                            )}
                          </span>
                          {locked ? (
                            <Badge tone="muted" className="shrink-0">
                              {t("editor.unifiedSound.alreadyAssigned")}
                            </Badge>
                          ) : (
                            <span
                              aria-hidden="true"
                              className={cn(
                                "grid size-4 shrink-0 place-items-center rounded-sm border",
                                checked ? "border-gold bg-gold text-on-gold" : "border-line-strong",
                              )}
                            >
                              {checked && <Check className="size-3" strokeWidth={3} />}
                            </span>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <EmptyState
                compact
                className="rounded-md border border-line"
                icon={<SearchX className="size-4" aria-hidden="true" />}
                title={selectedOnly && !search ? t("editor.picker.selectedEmpty") : t("editor.picker.tryOther")}
              />
            )}
          </div>
        </div>
      </div>
    </ConfirmDialog>
  );
}

function UnifiedSoundRow({
  entry,
  base,
  customOptions,
  baseAudioFiles,
  onEditItems,
  onRemove,
}: {
  entry: UnifiedSoundEntry;
  base?: BaseFilter;
  customOptions: Array<{ fileName: string; file?: File }>;
  baseAudioFiles: Array<{ fileName: string; originalPath: string }>;
  onEditItems: () => void;
  onRemove: (label: string) => void;
}) {
  const { t, catalogLocale } = useI18n();
  const versionKey = useAppStore((state) => profileVersionKey(state.profile));
  const catalogView = useAppStore((state) => state.catalogViews[versionKey]);
  const customSounds = useAppStore((state) => state.customSounds);
  const storedSoundMeta = useAppStore((state) => state.storedSoundMeta);
  const updateEntry = useAppStore((state) => state.updateUnifiedSoundEntry);
  const setCustomFile = useAppStore((state) => state.setUnifiedEntryCustomFile);
  const pickExistingSound = useAppStore((state) => state.pickUnifiedEntryExistingSound);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const firstItem = entry.itemIds[0] ? catalogView?.itemsById.get(entry.itemIds[0]) : undefined;
  const primaryLabel = catalogItemLabel(firstItem, catalogLocale, entry.itemIds[0] ?? "");
  const allLabels = entry.itemIds
    .map((id) => catalogItemLabel(catalogView?.itemsById.get(id), catalogLocale, id))
    .join(" · ");

  const sound = entry.muted ? undefined : entry.sound;
  const resolvedFile = resolveCustomSoundFile(customSounds, entry.id, sound);
  const missingCustom = !entry.muted && sound?.type === "custom" && !hasCustomSound(customSounds, storedSoundMeta, entry.id, sound);

  const soundValue = entry.muted
    ? MUTE_VALUE
    : !sound
      ? BUILTIN_PREFIX + "1"
      : sound.type === "custom"
        ? CUSTOM_PREFIX + sound.fileName
        : sound.type === "builtin"
          ? BUILTIN_PREFIX + sound.id
          : BASELINE_PREFIX + sound.fileName;

  const customGroupOptions = [
    ...customOptions.map((option) => ({ value: CUSTOM_PREFIX + option.fileName, label: option.fileName })),
    ...(sound?.type === "custom" && !customOptions.some((option) => option.fileName === sound.fileName)
      ? [{ value: CUSTOM_PREFIX + sound.fileName, label: `${sound.fileName} (${t("editor.unifiedSound.missingShort")})` }]
      : []),
    { value: PICK_FILE, label: t("editor.fields.pickFile") },
  ];

  const baseGroupMap = new Map<string, string>();
  for (const file of baseAudioFiles) baseGroupMap.set(file.originalPath, file.fileName);
  if ((sound?.type === "baseline" || sound?.type === "neversink") && !baseGroupMap.has(sound.fileName)) {
    baseGroupMap.set(sound.fileName, sound.fileName);
  }

  const groups: SelectGroup[] = [
    { label: t("editor.fields.customGroup"), options: customGroupOptions },
    ...(baseGroupMap.size > 0
      ? [
          {
            label: t("editor.unifiedSound.baseGroup"),
            options: [...baseGroupMap].map(([path, label]) => ({ value: BASELINE_PREFIX + path, label })),
          },
        ]
      : []),
    {
      label: t("editor.fields.builtinGroup"),
      options: Array.from({ length: 16 }, (_, index) => ({
        value: BUILTIN_PREFIX + (index + 1),
        label: t("editor.fields.builtinItem", { id: index + 1 }),
      })),
    },
  ];

  const volumeSupported =
    !entry.muted && sound && (sound.type === "builtin" || sound.type === "custom" || sound.type === "baseline");
  const currentVolume = volumeSupported ? sound.volume ?? 300 : 300;

  function handleVolumeChange(raw: string) {
    if (!sound || entry.muted) return;
    const parsed = raw === "" ? 300 : Math.max(0, Math.min(300, Math.round(Number(raw))));
    if (Number.isNaN(parsed)) return;
    if (sound.type === "builtin") {
      updateEntry(entry.id, { sound: { ...sound, volume: parsed } });
    } else if (sound.type === "custom") {
      const nextSound: PresetSound =
        parsed === 300 ? { type: "custom", fileName: sound.fileName } : { type: "custom", fileName: sound.fileName, volume: parsed };
      updateEntry(entry.id, { sound: nextSound });
    } else if (sound.type === "baseline") {
      updateEntry(entry.id, { sound: { ...sound, volume: parsed } });
    }
  }

  return (
    <li className="grid gap-2 rounded-md border border-line bg-surface-2/85 px-2.5 py-1.5 transition-colors duration-150 hover:border-line-strong/60 @2xl:grid-cols-[minmax(10.5rem,1.25fr)_minmax(12.5rem,1.65fr)_5.25rem_auto] @2xl:items-center @2xl:gap-2.5">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <Tooltip label={t("editor.unifiedSound.editItemsTip", { items: allLabels })}>
          <button
            type="button"
            onClick={onEditItems}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm py-0.5 text-left outline-none transition-colors hover:text-gold-bright focus-visible:ring-2 focus-visible:ring-gold-bright"
          >
            <span className="grid size-7 shrink-0 place-items-center rounded border border-line/70 bg-surface">
              <SmallItemGlyph item={firstItem} size={20} />
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-sm font-medium",
                entry.enabled ? "text-ink" : "text-ink-faint line-through",
              )}
            >
              {primaryLabel}
            </span>
            {entry.itemIds.length > 1 && (
              <Badge tone="muted" className="shrink-0">
                +{entry.itemIds.length - 1}
              </Badge>
            )}
          </button>
        </Tooltip>
      </div>

      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-1.5">
          <Select
            className="h-8 min-w-0 flex-1 text-xs"
            ariaLabel={t("editor.fields.soundAria", { rule: primaryLabel })}
            value={soundValue}
            options={[{ value: MUTE_VALUE, label: t("editor.unifiedSound.muteOption") }]}
            groups={groups}
            onValueChange={(next) => {
              if (next === MUTE_VALUE) {
                updateEntry(entry.id, { muted: true, sound: undefined });
              } else if (next === PICK_FILE) {
                fileInputRef.current?.click();
              } else if (next.startsWith(CUSTOM_PREFIX)) {
                const fileName = next.slice(CUSTOM_PREFIX.length);
                const option = customOptions.find((item) => item.fileName === fileName);
                if (option) pickExistingSound(entry.id, option);
              } else if (next.startsWith(BASELINE_PREFIX)) {
                const fileName = next.slice(BASELINE_PREFIX.length);
                updateEntry(entry.id, {
                  muted: undefined,
                  sound: { type: "baseline", fileName, volume: currentVolume },
                });
              } else if (next.startsWith(BUILTIN_PREFIX)) {
                const id = Number(next.slice(BUILTIN_PREFIX.length));
                updateEntry(entry.id, {
                  muted: undefined,
                  sound: { type: "builtin", id, volume: currentVolume },
                });
              }
            }}
          />
          <Tooltip label={t("editor.fields.pickFile")}>
            <label className="inline-flex shrink-0 cursor-pointer">
              <input
                ref={fileInputRef}
                type="file"
                className="peer sr-only"
                accept="audio/mpeg,audio/wav,audio/ogg"
                aria-label={t("editor.fields.customAria", { rule: primaryLabel })}
                onChange={(event) => {
                  setCustomFile(entry.id, event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
              <span
                className={cn(
                  buttonVariants({ size: "icon-sm", variant: "secondary" }),
                  "text-ink-muted peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-gold-bright",
                )}
              >
                <Upload aria-hidden="true" className="size-3.5" />
              </span>
            </label>
          </Tooltip>
        </div>
        {missingCustom && sound?.type === "custom" && (
          <p className="mt-1 flex items-center gap-1 truncate text-xs text-ember">
            <TriangleAlert aria-hidden="true" className="size-3 shrink-0" />
            <span className="truncate">{t("editor.unifiedSound.missingFileInline", { file: sound.fileName })}</span>
          </p>
        )}
      </div>

      <div className="flex items-center">
        {volumeSupported ? (
          <Input
            type="number"
            min={0}
            max={300}
            step={10}
            value={currentVolume}
            aria-label={t("editor.unifiedSound.volumeAria", { item: primaryLabel })}
            onChange={(event) => handleVolumeChange(event.target.value)}
            className="h-8 w-full font-mono text-xs text-right tabular-nums"
          />
        ) : (
          <Input
            value="—"
            disabled
            aria-label={t("editor.unifiedSound.volumeAria", { item: primaryLabel })}
            className="h-8 w-full font-mono text-xs text-center text-ink-faint"
          />
        )}
      </div>

      <div className="flex shrink-0 items-center justify-end gap-1.5">
        <SoundPreviewButton iconOnly muted={entry.muted} sound={sound} file={resolvedFile} base={base} />
        <Switch
          checked={entry.enabled}
          onCheckedChange={(enabled) => updateEntry(entry.id, { enabled })}
          label={t("editor.unifiedSound.rowEnableAria", { item: primaryLabel })}
          title={t("editor.unifiedSound.rowEnableAria", { item: primaryLabel })}
          className="gap-0 [&_label]:sr-only"
        />
        <IconButton
          label={t("editor.unifiedSound.removeRowAria", { item: primaryLabel })}
          variant="danger"
          size="icon-sm"
          onClick={() => onRemove(primaryLabel)}
        >
          <Trash2 aria-hidden="true" className="size-3.5" />
        </IconButton>
      </div>
    </li>
  );
}

/** 模块 ③：自定义音效。为通货与指定物品设置掉落音效，启用时覆盖自定义规则和基础过滤器的音效。 */
export function SoundModule() {
  const { t, catalogLocale } = useI18n();
  const open = useAppStore((state) => state.soundModuleOpen);
  const setOpen = useAppStore((state) => state.setSoundModuleOpen);
  const profile = useAppStore((state) => state.profile);
  const customSounds = useAppStore((state) => state.customSounds);
  const storedSoundMeta = useAppStore((state) => state.storedSoundMeta);
  const baseSoundInspection = useAppStore((state) => state.baseSoundInspection);
  const baseSoundLoading = useAppStore((state) => state.baseSoundLoading);
  const loadBaseSoundInspection = useAppStore((state) => state.loadBaseSoundInspection);
  const setUnifiedSoundsEnabled = useAppStore((state) => state.setUnifiedSoundsEnabled);
  const addPopularUnifiedSounds = useAppStore((state) => state.addPopularUnifiedSounds);
  const addUnifiedSoundItems = useAppStore((state) => state.addUnifiedSoundItems);
  const setUnifiedSoundEntryItems = useAppStore((state) => state.setUnifiedSoundEntryItems);
  const removeUnifiedSoundEntry = useAppStore((state) => state.removeUnifiedSoundEntry);
  const undoRemoveUnifiedSoundEntry = useAppStore((state) => state.undoRemoveUnifiedSoundEntry);
  const clearUnifiedSoundEntries = useAppStore((state) => state.clearUnifiedSoundEntries);
  const undoClearUnifiedSoundEntries = useAppStore((state) => state.undoClearUnifiedSoundEntries);
  const setSoundPackExportOpen = useAppStore((state) => state.setSoundPackExportOpen);
  const openSoundPackImport = useAppStore((state) => state.openSoundPackImport);

  const [query, setQuery] = useState("");
  const [pickerState, setPickerState] = useState<PickerState | null>(null);

  const base = profile.baseFilter;
  const unified = profile.unifiedSounds;
  const entries = useMemo(() => unified?.entries ?? [], [unified?.entries]);
  const masterEnabled = unified ? unified.enabled : false;
  const activeEntries = useMemo(() => entries.filter((entry) => entry.enabled), [entries]);

  useEffect(() => {
    if (open && base && !baseSoundInspection && !baseSoundLoading) {
      void loadBaseSoundInspection();
    }
  }, [open, base, baseSoundInspection, baseSoundLoading, loadBaseSoundInspection]);

  const versionKey = profileVersionKey(profile);
  const catalogView = useAppStore((state) => state.catalogViews[versionKey]);
  const customOptions = useMemo(
    () => customSoundOptions(profile.rules, customSounds, profile.overlays, entries, storedSoundMeta),
    [profile.rules, customSounds, profile.overlays, entries, storedSoundMeta],
  );

  const missingCount = useMemo(
    () =>
      activeEntries.filter(
        (entry) => !entry.muted && entry.sound?.type === "custom" && !hasCustomSound(customSounds, storedSoundMeta, entry.id, entry.sound),
      ).length,
    [activeEntries, customSounds, storedSoundMeta],
  );

  const assignedSet = useMemo(() => new Set(entries.flatMap((entry) => entry.itemIds)), [entries]);
  const popularCatalogItems = useMemo(
    () =>
      POPULAR_CURRENCY_PRESETS.flatMap((preset) => {
        const item = catalogView?.itemsById.get(preset.itemId);
        return item ? [{ preset, item }] : [];
      }),
    [catalogView],
  );
  const remainingPopularCount = useMemo(
    () => popularCatalogItems.filter(({ item }) => !assignedSet.has(item.id)).length,
    [popularCatalogItems, assignedSet],
  );

  const filteredEntries = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return entries;
    return entries.filter((entry) => {
      const soundMatch =
        entry.sound && "fileName" in entry.sound && entry.sound.fileName?.toLocaleLowerCase().includes(normalized);
      if (soundMatch) return true;
      return entry.itemIds.some((id) => {
        const item = catalogView?.itemsById.get(id);
        if (!item) return id.toLocaleLowerCase().includes(normalized);
        return [item.name, catalogItemLabel(item, catalogLocale), ...(item.searchNames ?? [])].some((text) =>
          text?.toLocaleLowerCase().includes(normalized),
        );
      });
    });
  }, [entries, query, catalogView, catalogLocale]);

  const pickerAssignedElsewhere = useMemo(() => {
    if (!pickerState) return new Set<string>();
    if (pickerState.mode === "add") return assignedSet;
    return new Set(entries.filter((entry) => entry.id !== pickerState.entryId).flatMap((entry) => entry.itemIds));
  }, [pickerState, assignedSet, entries]);

  const summaryText =
    entries.length === 0
      ? t("editor.unifiedSound.summaryEmpty")
      : !masterEnabled
        ? t("editor.unifiedSound.summaryOff", { count: entries.length })
        : t("editor.unifiedSound.summaryOn", { count: activeEntries.length });

  const headerBadge =
    masterEnabled && missingCount > 0 ? (
      <Badge tone="ember">{t("editor.unifiedSound.badgeMissing", { count: missingCount })}</Badge>
    ) : masterEnabled && activeEntries.length > 0 ? (
      <Badge tone="gold">
        <StatusDot tone="sage" />
        {t("editor.unifiedSound.badgeActive", { count: activeEntries.length })}
      </Badge>
    ) : customOptions.length > 0 ? (
      <Badge tone="muted">{t("editor.unifiedSound.libraryBadge", { count: customOptions.length })}</Badge>
    ) : undefined;

  const headerActions = (
    <>
      <Switch
        checked={masterEnabled}
        onCheckedChange={setUnifiedSoundsEnabled}
        label={t("editor.unifiedSound.headerToggle")}
        title={t("editor.unifiedSound.enableTip")}
      />
      {headerBadge}
    </>
  );

  function handleFillPopular() {
    const added = addPopularUnifiedSounds();
    if (added > 0) toast.success(t("editor.unifiedSound.toastAddedPopular", { count: added }));
  }

  function handleRemoveRow(id: string, label: string) {
    removeUnifiedSoundEntry(id);
    toast(t("editor.unifiedSound.toastRemovedRow", { name: label }), {
      action: { label: t("editor.rules.undo"), onClick: undoRemoveUnifiedSoundEntry },
    });
  }

  function handleClearAll() {
    const cleared = clearUnifiedSoundEntries();
    if (cleared > 0) {
      toast(t("editor.unifiedSound.toastCleared", { count: cleared }), {
        action: { label: t("editor.rules.undo"), onClick: undoClearUnifiedSoundEntries },
      });
    }
  }

  return (
    <>
      <CollapsiblePanel
        id="module-sounds"
        open={open}
        onOpenChange={setOpen}
        title={t("editor.unifiedSound.title")}
        summary={<span className={masterEnabled && missingCount > 0 ? "text-ember" : undefined}>{summaryText}</span>}
        actions={headerActions}
        bodyClassName="space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-line bg-surface-2 px-3 py-2.5">
          <p className="min-w-0 flex-1 basis-72 text-xs leading-relaxed text-ink-muted">
            {t("editor.unifiedSound.ruleNote")}
          </p>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {customOptions.length > 0 && (
              <Badge tone="muted">{t("editor.unifiedSound.libraryBadge", { count: customOptions.length })}</Badge>
            )}
            <Button size="sm" onClick={() => void openSoundPackImport()}>
              <PackagePlus aria-hidden="true" />
              {t("editor.soundPack.importBtn")}
            </Button>
            <Button size="sm" onClick={() => setSoundPackExportOpen(true)}>
              <FileArchive aria-hidden="true" />
              {t("editor.soundPack.exportBtn")}
            </Button>
          </div>
        </div>

        {entries.length === 0 ? (
          <div className="rounded-md border border-dashed border-line bg-bg/45 px-4 py-6 text-center">
            <p className="text-sm font-semibold text-ink">{t("editor.unifiedSound.emptyTitle")}</p>
            <p className="mx-auto mt-1 max-w-lg text-xs leading-relaxed text-ink-muted">
              {t("editor.unifiedSound.emptyDesc")}
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <Button variant="primary" size="sm" onClick={handleFillPopular}>
                <Sparkles aria-hidden="true" />
                {t("editor.unifiedSound.fillPopular")}
              </Button>
              <Button size="sm" onClick={() => setPickerState({ mode: "add" })}>
                <Plus aria-hidden="true" />
                {t("editor.unifiedSound.addItems")}
              </Button>
              <Button size="sm" onClick={() => void openSoundPackImport()}>
                <PackagePlus aria-hidden="true" />
                {t("editor.soundPack.importBtn")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" size="sm" onClick={() => setPickerState({ mode: "add" })}>
                <Plus aria-hidden="true" />
                {t("editor.unifiedSound.addItems")}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm">
                    <Coins aria-hidden="true" />
                    {t("editor.unifiedSound.popularMenu")}
                    <ChevronDown aria-hidden="true" className="text-ink-muted" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="max-h-80 overflow-y-auto">
                  <DropdownMenuItem disabled={remainingPopularCount === 0} onSelect={handleFillPopular}>
                    <Sparkles aria-hidden="true" />
                    {remainingPopularCount > 0
                      ? t("editor.unifiedSound.fillRemainingPopular", { count: remainingPopularCount })
                      : t("editor.unifiedSound.allPopularAdded")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {popularCatalogItems.map(({ item }) => {
                    const added = assignedSet.has(item.id);
                    const label = catalogItemLabel(item, catalogLocale);
                    return (
                      <DropdownMenuItem
                        key={item.id}
                        disabled={added}
                        onSelect={() => {
                          if (addUnifiedSoundItems([item.id], false) > 0) {
                            toast.success(t("editor.unifiedSound.toastAddedItem", { name: label }));
                          }
                        }}
                      >
                        <span className="grid size-4 shrink-0 place-items-center">
                          <SmallItemGlyph item={item} size={16} />
                        </span>
                        <span className="min-w-0 flex-1 truncate">{label}</span>
                        {added && <Check aria-hidden="true" className="size-3.5 shrink-0 text-gold" />}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>

              {entries.length >= 6 && (
                <SearchInput
                  className="w-44 sm:w-56"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label={t("editor.unifiedSound.searchAria")}
                  placeholder={t("editor.unifiedSound.searchPlaceholder")}
                />
              )}

              <div className="ml-auto flex items-center gap-2">
                <span className="font-mono text-xs text-ink-faint">
                  {t("editor.unifiedSound.countLabel", { count: entries.length })}
                </span>
                <Button size="sm" variant="ghost" onClick={handleClearAll}>
                  {t("editor.unifiedSound.clearAll")}
                </Button>
              </div>
            </div>

            <div
              className={cn(
                "@container space-y-1.5 transition-opacity duration-150",
                !masterEnabled && "opacity-60 focus-within:opacity-95",
              )}
            >
              <div
                aria-hidden="true"
                className="hidden px-2.5 text-xs font-medium text-ink-faint @2xl:grid @2xl:grid-cols-[minmax(10.5rem,1.25fr)_minmax(12.5rem,1.65fr)_5.25rem_auto] @2xl:items-center @2xl:gap-2.5"
              >
                <span>{t("editor.unifiedSound.colItem")}</span>
                <span>{t("editor.unifiedSound.colSound")}</span>
                <span className="text-right">{t("editor.unifiedSound.colVolume")}</span>
                <span className="text-right">{t("editor.unifiedSound.colActions")}</span>
              </div>

              {filteredEntries.length > 0 ? (
                <ul className="space-y-1" aria-label={t("editor.unifiedSound.listAria")}>
                  {filteredEntries.map((entry) => (
                    <UnifiedSoundRow
                      key={entry.id}
                      entry={entry}
                      base={base}
                      customOptions={customOptions}
                      baseAudioFiles={baseSoundInspection?.files ?? []}
                      onEditItems={() =>
                        setPickerState({ mode: "edit", entryId: entry.id, initialIds: entry.itemIds })
                      }
                      onRemove={(label) => handleRemoveRow(entry.id, label)}
                    />
                  ))}
                </ul>
              ) : (
                <p className="rounded-md border border-line bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">
                  {t("editor.unifiedSound.noSearchMatch")}
                </p>
              )}
            </div>
          </div>
        )}
      </CollapsiblePanel>

      {pickerState && (
        <UnifiedSoundItemPickerDialog
          pickerState={pickerState}
          assignedElsewhere={pickerAssignedElsewhere}
          onClose={() => setPickerState(null)}
          onSubmitAdd={(ids, grouped) => {
            const added = addUnifiedSoundItems(ids, grouped);
            if (added > 0) toast.success(t("editor.unifiedSound.toastAddedCount", { count: added }));
          }}
          onSubmitEdit={(entryId, ids) => setUnifiedSoundEntryItems(entryId, ids)}
        />
      )}
    </>
  );
}
