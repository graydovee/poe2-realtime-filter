"use client";

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, CornerDownRight, EyeOff, GripVertical, PauseCircle, Plus } from "lucide-react";

import { cn } from "../../../lib/cn";
import type { FilterRule } from "../../../lib/types";
import { useI18n } from "../../hooks/use-i18n";
import { useAppStore } from "../../state/store";
import { Button, IconButton } from "../ui/button";
import { Tooltip } from "../ui/tooltip";
import { BaseRuleList } from "./base-rule-list";
import { ruleSummary } from "./rule-summary";

const indexLabel = (format: (index: number) => string, rules: FilterRule[], id: string | number) => {
  const index = rules.findIndex((rule) => rule.id === id);
  return index < 0 ? "" : format(index + 1);
};

function SortableRule({ rule, index, selected, onSelect }: {
  rule: FilterRule;
  index: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useI18n();
  const summary = useAppStore((state) => state.editorSnapshot?.ruleViews[rule.id]?.summary);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: rule.id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "relative flex items-stretch rounded-md border transition-colors duration-150",
        selected
          ? "border-gold/60 bg-gold/8 before:absolute before:inset-y-1 before:left-0 before:w-0.5 before:rounded-full before:bg-gold"
          : "border-transparent hover:bg-surface-3/60",
        isDragging && "z-sticky border-gold/70 shadow-raised",
      )}
    >
      <button
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={t("editor.ruleList.reorderAria", { name: rule.name })}
        className="grid w-7 shrink-0 cursor-grab place-items-center rounded-md text-ink-faint transition-colors hover:text-ink active:cursor-grabbing"
      >
        <GripVertical aria-hidden="true" className="size-4" />
      </button>
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
        className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 py-2 pr-3 text-left"
      >
        <span className="flex items-center gap-2 text-sm">
          <span className="font-mono text-xs text-gold">{index + 1}</span>
          <span className={cn("min-w-0 flex-1 truncate font-medium", rule.enabled ? "text-ink" : "text-ink-faint line-through")}>
            {rule.name || t("editor.ruleList.namePlaceholder")}
          </span>
          {rule.continue && (
            <Tooltip label={t("editor.ruleList.continueTip")}>
              <CornerDownRight aria-hidden="true" className="size-3.5 shrink-0 text-gold" />
            </Tooltip>
          )}
          {rule.hidden && (
            <Tooltip label={t("editor.ruleList.hiddenTip")}>
              <EyeOff aria-hidden="true" className="size-3.5 shrink-0 text-ember" />
            </Tooltip>
          )}
          {!rule.enabled && (
            <Tooltip label={t("editor.ruleList.disabledTip")}>
              <PauseCircle aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
            </Tooltip>
          )}
        </span>
        <span className="line-clamp-2 pl-7 text-xs leading-snug text-ink-muted">{summary ?? ruleSummary(rule)}</span>
      </button>
    </li>
  );
}

/** 宽布局下的规则列表：拖动左侧手柄排序（键盘：空格拿起，上下键移动），上下按钮是等价的替代操作。 */
export function RuleList() {
  const { t } = useI18n();
  const rules = useAppStore((state) => state.profile.rules);
  const activeRuleId = useAppStore((state) => state.activeRuleId);
  const setActiveRuleId = useAppStore((state) => state.setActiveRuleId);
  const moveRule = useAppStore((state) => state.moveRule);
  const addRule = useAppStore((state) => state.addRule);
  const baseSelected = useAppStore((state) => state.activeBase !== null);
  const showBaseRules = useAppStore((state) => state.showBaseRules);
  const active = baseSelected ? undefined : rules.find((rule) => rule.id === activeRuleId) ?? rules[0];
  const index = active ? rules.indexOf(active) : -1;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const positionOf = (index: number) => t("editor.ruleList.positionLabel", { index });
  const announcements: Announcements = {
    onDragStart: ({ active: dragged }) => t("editor.ruleList.dragPick", { position: indexLabel(positionOf, rules, dragged.id) }),
    onDragOver: ({ active: dragged, over }) => (over ? t("editor.ruleList.dragOver", { index: rules.findIndex((rule) => rule.id === over.id) + 1 }) : indexLabel(positionOf, rules, dragged.id)),
    onDragEnd: ({ over }) => (over ? t("editor.ruleList.dragEnd", { index: rules.findIndex((rule) => rule.id === over.id) + 1 }) : t("editor.ruleList.dragNoChange")),
    onDragCancel: () => t("editor.ruleList.dragCancel"),
  };

  function onDragEnd({ active: dragged, over }: DragEndEvent) {
    if (!over || dragged.id === over.id) return;
    const from = rules.findIndex((rule) => rule.id === dragged.id);
    const to = rules.findIndex((rule) => rule.id === over.id);
    if (from >= 0 && to >= 0) moveRule(String(dragged.id), to - from);
  }

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis]}
        accessibility={{
          screenReaderInstructions: { draggable: t("editor.ruleList.dragInstructions") },
          announcements,
        }}
        onDragEnd={onDragEnd}
      >
        <SortableContext items={rules.map((rule) => rule.id)} strategy={verticalListSortingStrategy}>
          <ol className="space-y-1" aria-label={t("editor.ruleList.orderAria")}>
            {rules.map((rule, position) => (
              <SortableRule
                key={rule.id}
                rule={rule}
                index={position}
                selected={active?.id === rule.id}
                onSelect={() => setActiveRuleId(rule.id)}
              />
            ))}
          </ol>
        </SortableContext>
      </DndContext>
      <div className="flex items-center gap-1 border-t border-line pt-2">
        <IconButton label={t("editor.ruleList.moveUp")} size="icon-sm" disabled={index <= 0} onClick={() => active && moveRule(active.id, -1)}>
          <ArrowUp aria-hidden="true" />
        </IconButton>
        <IconButton
          label={t("editor.ruleList.moveDown")}
          size="icon-sm"
          disabled={index < 0 || index >= rules.length - 1}
          onClick={() => active && moveRule(active.id, 1)}
        >
          <ArrowDown aria-hidden="true" />
        </IconButton>
        <Button
          size="sm"
          className="ml-auto flex-1 border-dashed"
          disabled={rules.length >= 100}
          onClick={addRule}
        >
          <Plus aria-hidden="true" />
          {t("editor.ruleList.addRule")}
        </Button>
      </div>
      {showBaseRules && <BaseRuleList />}
    </div>
  );
}

/** 窄布局下的规则列表：一行可横向滚动的标签。 */
export function RuleStrip() {
  const { t } = useI18n();
  const rules = useAppStore((state) => state.profile.rules);
  const activeRuleId = useAppStore((state) => state.activeRuleId);
  const setActiveRuleId = useAppStore((state) => state.setActiveRuleId);
  const addRule = useAppStore((state) => state.addRule);
  const baseSelected = useAppStore((state) => state.activeBase !== null);
  const active = baseSelected ? undefined : rules.find((rule) => rule.id === activeRuleId) ?? rules[0];
  return (
    <div className="flex items-center gap-1.5 overflow-x-auto pb-1" aria-label={t("editor.ruleList.listAria")}>
      {rules.map((rule, index) => (
        <button
          key={rule.id}
          type="button"
          aria-pressed={active?.id === rule.id}
          onClick={() => setActiveRuleId(rule.id)}
          className={cn(
            "flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors duration-150",
            active?.id === rule.id ? "border-gold/60 bg-gold/8 text-ink" : "border-line bg-surface-2 text-ink-muted hover:text-ink",
          )}
        >
          <span className="font-mono text-gold">{index + 1}</span>
          <span className="max-w-40 truncate">{rule.name || t("editor.ruleList.namePlaceholder")}</span>
          {rule.continue && <CornerDownRight aria-hidden="true" className="size-3 shrink-0 text-gold" />}
          {rule.hidden && <EyeOff aria-hidden="true" className="size-3 shrink-0 text-ember" />}
          {!rule.enabled && <PauseCircle aria-hidden="true" className="size-3 shrink-0 text-ink-faint" />}
        </button>
      ))}
      <IconButton
        label={t("editor.ruleList.addRule")}
        variant="secondary"
        className="ml-1 border-dashed text-ink-muted"
        disabled={rules.length >= 100}
        onClick={addRule}
      >
        <Plus aria-hidden="true" />
      </IconButton>
    </div>
  );
}
