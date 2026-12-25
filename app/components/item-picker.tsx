"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Check, ChevronDown, ChevronRight, Coins, Gem, Layers, Package, SearchX, Shield, X } from "lucide-react";

import { cn } from "../../lib/cn";
import type { CatalogBootstrapItem, CatalogBootstrapNode } from "../../lib/desktop";
import type { FilterRule, Locale } from "../../lib/types";
import { useI18n } from "../hooks/use-i18n";
import { i18n } from "../i18n";
import {
  catalogGroupLabel,
  catalogItemLabel,
  collectNodeItemIds,
  filterBootstrapItems,
  filterCatalogTree,
  findCatalogNode,
  profileVersionKey,
  type IndexedCatalogView,
} from "../state/catalog-view";
import { useAppStore } from "../state/store";
import type { ItemPickerToggle } from "../state/types";
import { CachedItemImage } from "./cached-item-image";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { ConfirmDialog } from "./ui/dialog";
import { EmptyState } from "./ui/empty-state";
import { SearchInput } from "./ui/input";

/** 物品卡片固定高度，虚拟列表按这个高度估算。 */
const ROW_HEIGHT = 56;
const ROW_GAP = 8;

function ItemImage({ item }: { item: CatalogBootstrapItem }) {
  const [failed, setFailed] = useState(false);
  const group = item.categoryPath[0];
  const Icon = group === "gems" ? Gem : group === "equipment" || group === "uniques" ? Shield : item.stackable ? Coins : Package;
  return (
    <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-md border border-line/60 bg-surface">
      {item.icon && !failed ? (
        <CachedItemImage src={item.icon} alt="" width={32} height={32} className="size-8 object-contain" onError={() => setFailed(true)} />
      ) : (
        <Icon className="size-4 text-ink-muted" />
      )}
    </span>
  );
}

/** 没有图片的分类用的占位图标，和同一类物品的占位图标一致。 */
function CategoryGlyph({ root, className }: { root: string | undefined; className?: string }) {
  const Icon = root === "gems" ? Gem : root === "equipment" || root === "uniques" ? Shield : root === "currency" ? Coins : Package;
  return <Icon aria-hidden="true" className={className} />;
}

/** 分类的图标。图片和物品图标一样取自图床，第一次用到时取回并缓存在本地；取不回来时换成占位图标。 */
function CategoryImage({ src, root, size, glyph }: { src?: string; root: string | undefined; size: number; glyph: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <CategoryGlyph root={root} className={glyph} />;
  return <CachedItemImage src={src} alt="" width={size} height={size} className="size-full object-contain" onError={() => setFailed(true)} />;
}

function itemMeta(item: CatalogBootstrapItem, catalogView: IndexedCatalogView | undefined, locale: Locale) {
  const parts: string[] = [];
  if (item.category === "unique") {
    parts.push(i18n.t("editor.picker.uniqueMeta", { base: item.baseLocaleNames?.[locale] ?? item.matcherBaseType }));
  }
  if (item.matcherNonUnique) {
    parts.push(catalogGroupLabel(catalogView, item.categoryPath, locale) + (item.dropLevel ? i18n.t("editor.picker.dropLevel", { level: item.dropLevel }) : ""));
  }
  if (catalogItemLabel(item, locale) !== item.name) parts.push(item.name);
  return parts.join(" · ");
}

function ItemCard({ item, catalogView, priceText, selected, selectedOnly, onToggle }: {
  item: CatalogBootstrapItem;
  catalogView?: IndexedCatalogView;
  /** 后端行情投影的单件格式化价格；没有报价的物品不传。 */
  priceText?: string;
  selected: boolean;
  selectedOnly: boolean;
  onToggle: () => void;
}) {
  const { t, catalogLocale } = useI18n();
  const checked = selected || selectedOnly;
  const label = catalogItemLabel(item, catalogLocale);
  const meta = itemMeta(item, catalogView, catalogLocale);
  return (
    <div
      className={cn(
        "flex items-center gap-1 rounded-md border p-1.5 transition-colors duration-150",
        checked ? "border-gold/60 bg-gold/8" : "border-line bg-surface hover:border-line-strong hover:bg-surface-2",
      )}
    >
      <button
        type="button"
        aria-pressed={checked}
        aria-label={selectedOnly ? t("editor.picker.removeAria", { label }) : label}
        onClick={onToggle}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-sm text-left outline-none"
      >
        <ItemImage item={item} />
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-xs font-medium", checked ? "text-gold-bright" : "text-ink")} title={label}>
            {label}
          </span>
          <span className="flex min-w-0 items-center gap-2 text-xs text-ink-muted">
            <span className="min-w-0 truncate" title={meta}>
              {meta}
            </span>
            {priceText && (
              <span className="ml-auto shrink-0 pr-1 font-mono text-ink" title={t("editor.picker.itemPrice")}>
                {priceText}
              </span>
            )}
          </span>
        </span>
      </button>
      <span
        aria-hidden="true"
        className={cn(
          "grid size-4 shrink-0 place-items-center rounded-sm border",
          checked ? "border-gold bg-gold text-on-gold" : "border-line-strong",
        )}
      >
        {checked && (selectedOnly ? <X className="size-3" strokeWidth={3} /> : <Check className="size-3" strokeWidth={3} />)}
      </span>
    </div>
  );
}

type TreeRow = { node: CatalogBootstrapNode; depth: number; open: boolean };

type ItemPickerProps = {
  itemIds: string[];
  items?: CatalogBootstrapItem[];
  flat?: boolean;
  showPrices?: boolean;
} & (
  | { onToggle: (toggle: ItemPickerToggle) => void; onClear: () => void; onPick?: never }
  | { onPick: (id: string) => void; onToggle?: never; onClear?: never }
);

function ItemPicker({ itemIds, items: customItems, flat = false, showPrices = false, onToggle, onClear, onPick }: ItemPickerProps) {
  const { t, catalogLocale } = useI18n();
  const versionKey = useAppStore((state) => profileVersionKey(state.profile));
  const catalogView = useAppStore((state) => state.catalogViews[versionKey]);
  const priceDisplayById = useAppStore((state) => state.editorSnapshot?.priceDisplayById);
  const items = useMemo(() => customItems ?? catalogView?.pickerItems ?? [], [customItems, catalogView]);
  const [query, setQuery] = useState("");
  const [path, setPath] = useState<string[]>([]);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set([""]));
  const [columns, setColumns] = useState(2);
  const scrollRef = useRef<HTMLDivElement>(null);

  const search = query.trim();
  const tree = useMemo(() => {
    if (!catalogView) return undefined;
    if (!customItems) return catalogView.categoryTree;
    const allowed = new Set(customItems.map((item) => item.id));
    return filterCatalogTree(catalogView.categoryTree, allowed) ?? catalogView.categoryTree;
  }, [catalogView, customItems]);

  const itemsById = useMemo(
    () => catalogView?.itemsById ?? new Map(items.map((item) => [item.id, item])),
    [catalogView, items],
  );
  const selected = useMemo(() => new Set(itemIds), [itemIds]);
  const matching = useMemo(() => filterBootstrapItems(items, query), [items, query]);
  const current = tree ? findCatalogNode(tree, path) ?? tree : undefined;
  const currentDirectItems = useMemo(
    () => (current?.itemIds ?? []).map((id) => itemsById.get(id)).filter((item): item is CatalogBootstrapItem => Boolean(item)),
    [current, itemsById],
  );
  const currentSubtreeItems = useMemo(
    () => collectNodeItemIds(current).map((id) => itemsById.get(id)).filter((item): item is CatalogBootstrapItem => Boolean(item)),
    [current, itemsById],
  );
  const selectedItems = useMemo(
    () => [...selected].map((id) => itemsById.get(id)).filter((item): item is CatalogBootstrapItem => Boolean(item)),
    [selected, itemsById],
  );
  const visibleItems = selectedOnly ? filterBootstrapItems(selectedItems, query) : search || flat ? matching : currentDirectItems;
  const hasVisibleItems = visibleItems.length > 0;
  const scope = search ? matching : currentSubtreeItems;
  const stackables = scope.filter((item) => item.stackable);
  const canBatch = Boolean(search || path.length);
  const group = search ? t("editor.picker.searchResults") : path.length ? catalogGroupLabel(catalogView, current?.path ?? path, catalogLocale) : t("editor.picker.allItems");
  const count = (list: readonly CatalogBootstrapItem[]) => list.reduce((total, item) => total + (selected.has(item.id) ? 1 : 0), 0);

  const totals = useMemo(() => {
    const map = new Map<string, number>();
    if (!tree) return map;
    const walk = (node: CatalogBootstrapNode): number => {
      let total = node.itemIds.length;
      for (const child of node.children) total += walk(child);
      map.set(node.path.join("/"), total);
      return total;
    };
    walk(tree);
    return map;
  }, [tree]);

  const rows = useMemo(() => {
    const list: TreeRow[] = [];
    if (!tree) return list;
    const walk = (node: CatalogBootstrapNode, depth: number) => {
      for (const child of node.children) {
        const open = expanded.has(child.path.join("/"));
        list.push({ node: child, depth, open });
        if (open) walk(child, depth + 1);
      }
    };
    walk(tree, 1);
    return list;
  }, [tree, expanded]);

  const toggleExpanded = (id: string) =>
    setExpanded((currentSet) => {
      const next = new Set(currentSet);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  function navigate(nextPath: string[]) {
    setPath(nextPath);
    setExpanded((currentSet) => {
      const next = new Set(currentSet);
      for (let index = 1; index <= nextPath.length; index += 1) next.add(nextPath.slice(0, index).join("/"));
      return next;
    });
  }

  function toggle(list: readonly CatalogBootstrapItem[], checked: boolean, label: string, key: string, categoryPath?: string[]) {
    onToggle?.({ ids: list.map((item) => item.id), checked, label, key, ...(categoryPath?.length ? { categoryPath } : {}) });
  }

  const virtualizer = useVirtualizer({
    count: visibleItems.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT + ROW_GAP,
    overscan: 6,
    lanes: columns,
  });

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const update = () => setColumns(element.clientWidth >= 640 ? 2 : 1);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasVisibleItems]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [query, path, selectedOnly]);

  const childNodes = current?.children ?? [];
  const showCategories = !flat && !selectedOnly && !search && childNodes.length > 0;

  return (
    <div className={cn("grid gap-3", !flat && "md:grid-cols-[14.5rem_minmax(0,1fr)]")}>
      {!flat && <nav aria-label={t("editor.picker.categoriesNav")} className="max-h-[min(26rem,52dvh)] overflow-y-auto overscroll-contain rounded-md border border-line bg-surface-2/50 p-1.5">
        <>
          <div className="flex h-8 items-center gap-1.5 rounded-sm px-1.5">
            <span className="w-4 shrink-0" />
            {onToggle && (
              <Checkbox
                aria-label={t("editor.picker.selectAllCategories")}
                checked={selectedItems.length === 0 ? false : selectedItems.length === totals.get("") ? true : "indeterminate"}
                onCheckedChange={(checked) => toggle(items, checked === true, t("editor.picker.allCategories"), "")}
              />
            )}
            <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center">
              <Layers className="size-4 text-ink-faint" />
            </span>
            <button
              type="button"
              aria-current={!path.length ? "location" : undefined}
              onClick={() => navigate([])}
              className={cn(
                "min-w-0 flex-1 cursor-pointer truncate rounded-sm py-1 text-left text-xs hover:text-gold-bright",
                !path.length ? "font-semibold text-gold-bright" : "text-ink",
              )}
            >
              {t("editor.picker.allCategories")}
            </button>
            <span className="font-mono text-xs text-ink-faint">{totals.get("") ?? 0}</span>
          </div>
          {rows.map(({ node, depth, open }) => {
            const id = node.path.join("/");
            const name = catalogGroupLabel(catalogView, node.path, catalogLocale);
            const total = totals.get(id) ?? 0;
            const nodeItems = collectNodeItemIds(node)
              .map((itemId) => itemsById.get(itemId))
              .filter((item): item is CatalogBootstrapItem => Boolean(item));
            const chosen = count(nodeItems);
            const active = id === path.join("/");
            return (
              <div
                key={id}
                className={cn("flex h-8 items-center gap-1 rounded-sm pr-1.5 transition-colors duration-150 hover:bg-surface-3", active && "bg-surface-3")}
                style={{ paddingLeft: 6 + depth * 12 }}
              >
                <button
                  type="button"
                  aria-label={open ? t("editor.picker.collapse", { name }) : t("editor.picker.expand", { name })}
                  aria-expanded={open}
                  disabled={!node.children.length}
                  onClick={() => toggleExpanded(id)}
                  className="grid w-4 shrink-0 cursor-pointer place-items-center rounded-sm text-ink-faint hover:text-ink disabled:cursor-default disabled:opacity-0"
                >
                  {open ? <ChevronDown aria-hidden="true" className="size-3.5" /> : <ChevronRight aria-hidden="true" className="size-3.5" />}
                </button>
                {onToggle && (
                  <Checkbox
                    aria-label={t("editor.picker.selectCategory", { name })}
                    checked={chosen === 0 ? false : chosen === total ? true : "indeterminate"}
                    onCheckedChange={(checked) => toggle(nodeItems, checked === true, name, id, node.path)}
                  />
                )}
                <span aria-hidden="true" className="grid size-4 shrink-0 place-items-center">
                  <CategoryImage src={node.icon} root={node.path[0]} size={16} glyph="size-3.5 text-ink-faint" />
                </span>
                <button
                  type="button"
                  aria-current={active ? "location" : undefined}
                  onClick={() => navigate(node.path)}
                  className={cn("min-w-0 flex-1 cursor-pointer truncate rounded-sm py-1 text-left text-xs hover:text-gold-bright", active ? "font-semibold text-gold-bright" : "text-ink")}
                >
                  {name}
                </button>
                <span className={cn("font-mono text-xs", chosen ? "text-gold-bright" : "text-ink-faint")}>
                  {chosen ? `${chosen}/${total}` : total}
                </span>
              </div>
            );
          })}
        </>
      </nav>}

      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            className="min-w-40 flex-1"
            value={query}
            aria-label={t("editor.picker.searchAria")}
            placeholder={t("editor.picker.searchPlaceholder")}
            onChange={(event) => setQuery(event.target.value)}
          />
          {onToggle && (
            <Button
              size="sm"
              variant={selectedOnly ? "secondary" : "ghost"}
              aria-pressed={selectedOnly}
              onClick={() => setSelectedOnly(!selectedOnly)}
            >
              {t("editor.picker.selectedCount", { count: selected.size })}
            </Button>
          )}
        </div>

        {!flat && !selectedOnly && (
          <nav aria-label={t("editor.picker.currentCategory")} className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-ink-muted">
            <button type="button" onClick={() => navigate([])} className={cn("cursor-pointer rounded-sm px-1 py-0.5 hover:text-ink", !path.length && "text-gold-bright")}>
              {t("editor.picker.allCategories")}
            </button>
            {path.map((key, index) => (
              <span key={key + index} className="flex min-w-0 items-center gap-1">
                <ChevronRight aria-hidden="true" className="size-3 shrink-0 text-ink-faint" />
                <button
                  type="button"
                  aria-current={index === path.length - 1 ? "location" : undefined}
                  onClick={() => navigate(path.slice(0, index + 1))}
                  className={cn("cursor-pointer truncate rounded-sm px-1 py-0.5 hover:text-ink", index === path.length - 1 && "font-medium text-gold-bright")}
                >
                  {catalogGroupLabel(catalogView, path.slice(0, index + 1), catalogLocale)}
                </button>
              </span>
            ))}
            <span className="ml-auto text-ink-faint">{group}</span>
          </nav>
        )}

        {onToggle && !selectedOnly && (canBatch || stackables.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-line bg-surface-2 px-2 py-1.5">
            {canBatch && <span className="mr-auto px-1 text-xs text-ink-muted">{t("editor.picker.selectedOfTotal", { selected: count(scope), total: scope.length })}</span>}
            {canBatch && (
              <Button size="sm" variant="ghost" disabled={scope.length === count(scope)} onClick={() => toggle(scope, true, group, search ? "search" : path.join("/"), !search && path.length ? path : undefined)}>
                {search ? t("editor.picker.selectAllSearch") : t("editor.picker.selectAllCategory")}
              </Button>
            )}
            {canBatch && (
              <Button size="sm" variant="ghost" disabled={count(scope) === 0} onClick={() => toggle(scope, false, group, path.join("/"), !search && path.length ? path : undefined)}>
                {t("editor.picker.clearSelected")}
              </Button>
            )}
            {stackables.length > 0 && (
              <Button
                size="sm"
                variant="ghost"
                disabled={stackables.length === count(stackables)}
                onClick={() => toggle(stackables, true, t("editor.picker.stackableGroup"), `${path.join("/")}/stackable`)}
              >
                {t("editor.picker.selectAllStackable")}
              </Button>
            )}
          </div>
        )}

        {showCategories && (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-2" role="group" aria-label={t("editor.picker.categoriesNav")}>
            {childNodes.map((child) => {
              const childItems = collectNodeItemIds(child)
                .map((itemId) => itemsById.get(itemId))
                .filter((item): item is CatalogBootstrapItem => Boolean(item));
              const chosen = count(childItems);
              const name = catalogGroupLabel(catalogView, child.path, catalogLocale);
              return (
                <div key={child.path.join("/")} className="flex min-w-0 rounded-md border border-line bg-surface transition-colors duration-150 hover:border-line-strong">
                  <button
                    type="button"
                    onClick={() => navigate(child.path)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-left hover:text-gold-bright"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-md border border-line/60 bg-surface p-1">
                        <CategoryImage src={child.icon} root={child.path[0]} size={32} glyph="size-4 text-ink-muted" />
                      </span>
                      <span className="min-w-0">
                        <span className="line-clamp-2 text-sm leading-snug text-ink">{name}</span>
                        <span className="text-xs text-ink-muted">
                          {onPick ? t("editor.picker.itemsCount", { count: childItems.length }) : t("editor.picker.selectedOfTotal", { selected: chosen, total: childItems.length })}
                        </span>
                      </span>
                    </span>
                    <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-ink-muted" />
                  </button>
                  {onToggle && (
                    <button
                      type="button"
                      aria-label={t("editor.picker.selectCategory", { name })}
                      aria-pressed={chosen === childItems.length ? true : chosen > 0 ? "mixed" : false}
                      onClick={() => toggle(childItems, chosen !== childItems.length, name, child.path.join("/"), child.path)}
                      className={cn(
                        "w-12 shrink-0 cursor-pointer border-l border-line text-xs transition-colors hover:bg-gold/10",
                        chosen ? "text-gold-bright" : "text-ink-muted",
                      )}
                    >
                      {chosen === childItems.length ? t("editor.picker.stateSelected") : chosen > 0 ? t("editor.picker.statePartial") : t("editor.picker.stateAll")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {hasVisibleItems && (
          <div
            ref={scrollRef}
            className={cn(
              "max-h-[min(26rem,52dvh)] overflow-y-auto overscroll-contain rounded-md border border-line bg-surface-2/50 p-2",
              !flat && "h-[min(26rem,52dvh)]",
            )}
            aria-label={selectedOnly ? t("editor.picker.selectedList") : t("editor.picker.itemList")}
          >
            <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
              {virtualizer.getVirtualItems().map((row) => {
                const item = visibleItems[row.index];
                if (!item) return null;
                const checked = selected.has(item.id);
                const label = catalogItemLabel(item, catalogLocale);
                return (
                  <div
                    key={item.id}
                    style={{
                      position: "absolute", top: 0, left: 0, width: "100%", height: ROW_HEIGHT, transform: `translateY(${row.start}px)`,
                      gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                    }}
                    className="pointer-events-none grid gap-2 pr-1"
                  >
                    <div style={{ gridColumn: row.lane + 1 }} className="pointer-events-auto h-full">
                      <ItemCard
                        item={item}
                        catalogView={catalogView}
                        priceText={showPrices && item.priceable ? priceDisplayById?.[item.id] : undefined}
                        selected={checked}
                        selectedOnly={selectedOnly}
                        onToggle={() => {
                          if (onPick) onPick(item.id);
                          else toggle([item], !checked, label, item.id);
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {!hasVisibleItems && (flat || selectedOnly || search || childNodes.length === 0) && (
          <EmptyState
            compact
            className="rounded-md border border-line"
            icon={<SearchX className="size-4" aria-hidden="true" />}
            title={selectedOnly && !search ? t("editor.picker.selectedEmpty") : t("editor.picker.tryOther")}
          />
        )}
        {onClear && selectedOnly && itemIds.length > 0 && (
          <Button size="sm" variant="ghost" className="self-start" onClick={onClear}>
            {t("editor.picker.clearSelection")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** 选择规则物品、跳过物品或单个特效来源。点选即时生效，全部集合运算由后端 `profile_mutate` 执行。 */
export function ItemPickerDialog() {
  const { t } = useI18n();
  const target = useAppStore((state) => state.picker);
  const closePicker = useAppStore((state) => state.closePicker);
  const profile = useAppStore((state) => state.profile);
  const activeRuleId = useAppStore((state) => state.activeRuleId);
  const versionKey = profileVersionKey(profile);
  const catalogView = useAppStore((state) => state.catalogViews[versionKey]);
  const editorSnapshot = useAppStore((state) => state.editorSnapshot);
  const mutateRuleTarget = useAppStore((state) => state.mutateRuleTarget);
  const setRuleAppearance = useAppStore((state) => state.setRuleAppearance);
  const toggleSkipped = useAppStore((state) => state.toggleSkipped);
  const clearSkipped = useAppStore((state) => state.clearSkipped);

  if (!target) return null;

  if (target === "skipped") {
    return (
      <ConfirmDialog
        open
        onOpenChange={(open) => {
          if (!open) closePicker();
        }}
        size="xl"
        title={t("editor.picker.skipTitle")}
        description={t("editor.picker.skipDesc")}
        footer={
          <>
            <span className="mr-auto text-xs text-ink-muted">{t("editor.picker.skippedCount", { count: profile.skippedItemIds.length })}</span>
            <Button variant="primary" onClick={closePicker}>
              {t("editor.picker.done")}
            </Button>
          </>
        }
      >
        <ItemPicker itemIds={profile.skippedItemIds} onToggle={toggleSkipped} onClear={clearSkipped} />
      </ConfirmDialog>
    );
  }

  if (typeof target !== "string") {
    const rule = profile.rules.find((entry) => entry.id === target.ruleId);
    if (!rule) return null;
    const candidates = target.itemIds
      ? target.itemIds
          .map((id) => catalogView?.itemsById.get(id))
          .filter((item): item is CatalogBootstrapItem => Boolean(item))
      : catalogView?.pickerItems ?? [];
    return (
      <ConfirmDialog
        open
        onOpenChange={(open) => {
          if (!open) closePicker();
        }}
        size={target.itemIds ? "lg" : "xl"}
        title={target.itemIds ? t("editor.picker.sourcePresetTitle") : t("editor.picker.sourceItemTitle")}
        description={target.itemIds
          ? t("editor.picker.sourcePresetDesc")
          : profile.baseFilter
            ? t("editor.picker.sourceItemDescBase")
            : t("editor.picker.sourceItemDescNone")}
        footer={<Button onClick={closePicker}>{t("editor.picker.cancel")}</Button>}
      >
        <ItemPicker
          items={candidates.filter((item) => item.canFollowBaseline)}
          itemIds={rule.baselineEffectItemId ? [rule.baselineEffectItemId] : []}
          flat={Boolean(target.itemIds)}
          onPick={(itemId) => {
            setRuleAppearance(rule.id, { itemId });
            closePicker();
          }}
        />
      </ConfirmDialog>
    );
  }

  const rule = profile.rules.find((entry) => entry.id === activeRuleId) ?? profile.rules[0];
  if (!rule) return null;
  const resolvedRuleItemIds = editorSnapshot?.ruleViews[rule.id]?.resolvedItemIds ?? rule.target.itemIds ?? [];
  return (
    <RuleItemPickerDialog
      rule={rule}
      resolvedItemIds={resolvedRuleItemIds}
      onClose={closePicker}
      onToggle={(toggle) => {
        const action = toggle.categoryPath?.length
          ? { type: "toggleCategory", path: toggle.categoryPath, checked: toggle.checked }
          : toggle.ids.length === 1
            ? { type: "toggleItem", itemId: toggle.ids[0], checked: toggle.checked }
            : { type: "applyItemsDelta", ids: toggle.ids, checked: toggle.checked };
        void mutateRuleTarget(rule.id, action);
      }}
      onClear={() => void mutateRuleTarget(rule.id, { type: "clear" })}
    />
  );
}

/** 为规则的物品条件选择物品。有行情报价的物品带着单件价格，按价值挑选时不用另查行情。 */
function RuleItemPickerDialog({ rule, resolvedItemIds, onClose, onToggle, onClear }: {
  rule: FilterRule;
  resolvedItemIds: string[];
  onClose: () => void;
  onToggle: (toggle: ItemPickerToggle) => void;
  onClear: () => void;
}) {
  const { t } = useI18n();
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="xl"
      title={t("editor.picker.pickTitle")}
      description={t("editor.picker.pickDesc", { name: rule.name })}
      footer={
        <>
          <span className="mr-auto text-xs text-ink-muted">{t("editor.picker.selectedFooter", { count: resolvedItemIds.length })}</span>
          <Button variant="primary" onClick={onClose}>
            {t("editor.picker.done")}
          </Button>
        </>
      }
    >
      <ItemPicker itemIds={resolvedItemIds} showPrices onToggle={onToggle} onClear={onClear} />
    </ConfirmDialog>
  );
}
