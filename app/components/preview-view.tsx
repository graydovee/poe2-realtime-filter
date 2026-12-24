"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Copy, WrapText } from "lucide-react";

import { cn } from "../../lib/cn";
import { tokenizeFilter, type FilterLine, type FilterToken } from "../../lib/filter-highlight";
import { formatDateTime } from "../../lib/i18n/locale";
import { marketSource } from "../../lib/pricing";
import { useI18n } from "../hooks/use-i18n";
import type { Generated } from "../state/types";
import { Alert } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button, IconButton } from "./ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { toast } from "./ui/toast";

function tokenClass(token: FilterToken) {
  if (token.kind === "rule") return /^hide$/i.test(token.text) ? "font-semibold text-ember" : "font-semibold text-gold-bright";
  const classes = {
    prop: "text-ink",
    op: "text-ink-muted",
    num: "text-gold/90",
    str: "text-sage",
    value: "text-ink-muted",
    comment: "text-ink-faint italic",
  } as const;
  return classes[token.kind];
}

function FilterCode({ code }: { code: string }) {
  const { t } = useI18n();
  const [wrap, setWrap] = useState(false);
  const lines = useMemo(() => tokenizeFilter(code), [code]);
  return (
    <div className="overflow-hidden rounded-lg border border-line">
      <div className="flex items-center justify-between gap-2 border-b border-line bg-surface-2 px-3 py-1.5">
        <span className="font-mono text-xs text-ink-faint">{t("editor.previewView.lines", { count: lines.length })}</span>
        <div className="flex items-center gap-1">
          <IconButton
            label={wrap ? t("editor.previewView.wrapOff") : t("editor.previewView.wrapOn")}
            size="icon-sm"
            aria-pressed={wrap}
            onClick={() => setWrap((current) => !current)}
          >
            <WrapText aria-hidden="true" />
          </IconButton>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              navigator.clipboard.writeText(code).then(
                () => toast.success(t("editor.previewView.copied")),
                () => toast.error(t("editor.previewView.copyFailed")),
              )
            }
          >
            <Copy aria-hidden="true" />
            {t("editor.previewView.copyCode")}
          </Button>
        </div>
      </div>
      <div
        role="region"
        aria-label={t("editor.previewView.contentAria")}
        tabIndex={0}
        className="max-h-[60dvh] overflow-auto bg-bg p-3 font-mono text-xs leading-relaxed"
      >
        {lines.map((line, index) => (
          <Line key={index} line={line} wrap={wrap} />
        ))}
      </div>
    </div>
  );
}

function Line({ line, wrap }: { line: FilterLine; wrap: boolean }) {
  if (line.type === "blank") return <div className={wrap ? "min-h-[1.625em]" : "h-[1.625em]"} />;
  const startsBlock = line.type === "rule";
  return (
    <div
      className={cn(
        "py-0.5 pr-2",
        wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre",
        startsBlock && "mt-1 border-t border-line/60 pt-1.5 first:mt-0 first:border-t-0 first:pt-0.5",
      )}
    >
      {line.indent}
      {line.tokens.map((token, index) => (
        <span key={index} className={tokenClass(token)}>
          {token.text}
        </span>
      ))}
    </div>
  );
}

function Facts({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-ink-muted">{label}</dt>
          <dd className="min-w-0 text-right text-ink [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function RulesTab({ generated }: { generated: Generated }) {
  const { t } = useI18n();
  const report = generated.safetyReport;
  const covered = report.coveredRules ?? [];
  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <section className="rounded-lg border border-line bg-surface-2/60 p-4">
        <h3 className="mb-3 text-sm font-semibold text-ink">{t("editor.previewView.appliedRules")}</h3>
        {generated.appliedRules.length ? (
          <ul className="space-y-1.5">
            {generated.appliedRules.map((rule) => (
              <li key={rule.ruleId} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-ink">{rule.ruleName}</span>
                <span className="shrink-0 font-mono text-xs text-ink-muted">{t("editor.previewView.itemsCount", { count: rule.itemCount })}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-muted">{t("editor.previewView.noRules")}</p>
        )}
      </section>
      <div className="grid content-start gap-4">
        {covered.length > 0 && (
          <Alert tone="gold" title={t("editor.previewView.coveredTitle", { count: covered.length })}>
            <ul className="list-disc pl-4">
              {covered.map((rule) => (
                <li key={rule.ruleId}>{rule.ruleName}</li>
              ))}
            </ul>
          </Alert>
        )}
        {report.warnings.map((warning) => (
          <Alert key={warning} tone="gold">{warning}</Alert>
        ))}
        {(report.baselineIssues ?? []).map((issue) => (
          <Alert key={issue} tone="ember" title={t("editor.previewView.baselineIncompat")}>
            <p className="break-words">{issue}</p>
          </Alert>
        ))}
        {report.hiddenHighValueItems.length > 0 && (
          <Alert tone="gold" title={t("editor.previewView.hiddenHigh")}>
            <p className="break-words">{report.hiddenHighValueItems.join(t("editor.previewView.listSeparator"))}</p>
          </Alert>
        )}
        {report.passed && !covered.length && !report.warnings.length && !report.hiddenHighValueItems.length && (
          <Alert tone="sage">{t("editor.previewView.noWarnings")}</Alert>
        )}
      </div>
    </div>
  );
}

/** 生成预览：过滤器内容（带语法着色）、应用的规则与安全检查、模板与行情。 */
export function PreviewView({ generated }: { generated: Generated }) {
  const { t, locale } = useI18n();
  const report = generated.safetyReport;
  const market = generated.market;
  return (
    <div className="grid gap-4">
      {report.passed ? (
        report.hiddenHighValueItems.length > 0 ? (
          <Alert tone="gold" role="status" title={t("editor.previewView.passedHighTitle", { count: report.hiddenHighValueItems.length })}>
            {t("editor.previewView.passedHighDesc")}
          </Alert>
        ) : (
          <Alert tone="sage" role="status" title={t("editor.previewView.passed")} />
        )
      ) : (report.baselineIssues ?? []).length > 0 ? (
        // 基础过滤器的问题是改规则解决不了的，横幅直接说原因和办法，别让人去查规则。
        <Alert tone="ember" title={t("editor.previewView.incompatFail")}>
          <p className="break-words">{report.baselineIssues[0]}</p>
          <p>{t("editor.previewView.regenerate")}</p>
        </Alert>
      ) : (
        <Alert tone="ember" title={t("editor.previewView.conflict")}>
          {t("editor.previewView.conflictDesc")}
        </Alert>
      )}
      <Tabs key={report.passed ? "pass" : "fail"} defaultValue={report.passed ? "code" : "rules"}>
        <TabsList>
          <TabsTrigger value="code">{t("editor.previewView.tabCode")}</TabsTrigger>
          <TabsTrigger value="rules">
            {t("editor.previewView.tabRules")}
            {(!report.passed || report.hiddenHighValueItems.length > 0) && (
              <Badge tone={report.passed ? "gold" : "ember"} className="ml-1">!</Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="market">{t("editor.previewView.tabMarket")}</TabsTrigger>
        </TabsList>
        <TabsContent value="code">
          <FilterCode code={generated.filterFile} />
        </TabsContent>
        <TabsContent value="rules">
          <RulesTab generated={generated} />
        </TabsContent>
        <TabsContent value="market">
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-lg border border-line bg-surface-2/60 p-4">
              <h3 className="mb-3 text-sm font-semibold text-ink">{t("editor.previewView.template")}</h3>
              <p className="break-all font-mono text-xs leading-relaxed text-ink">{generated.baselineFile || t("editor.inspector.customOnly")}</p>
            </section>
            <section className="rounded-lg border border-line bg-surface-2/60 p-4">
              <h3 className="mb-3 text-sm font-semibold text-ink">{t("editor.previewView.market")}</h3>
              <Facts
                rows={[
                  [t("editor.previewView.season"), market.league],
                  [t("editor.previewView.marketSource"), market.rates ? marketSource(market, locale) : t("editor.previewView.noMarket")],
                  [t("editor.previewView.marketTime"), market.rates ? formatDateTime(market.capturedAt, locale) : t("editor.previewView.notUpdated")],
                  [
                    t("editor.previewView.rate"),
                    market.rates ? `1D = ${market.rates.divineToChaos}C / ${market.rates.divineToExalted}E` : t("editor.previewView.noRate"),
                  ],
                ]}
              />
            </section>
            <section className="rounded-lg border border-line bg-surface-2/60 p-4 lg:col-span-2">
              <h3 className="mb-3 text-sm font-semibold text-ink">{t("editor.previewView.dataNotes")}</h3>
              <Facts
                rows={[
                  [t("editor.previewView.catalog"), t("editor.previewView.itemsCount", { count: report.catalogSize })],
                  [t("editor.previewView.unpriced"), t("editor.previewView.itemsCount", { count: report.unpricedItems })],
                  [t("editor.previewView.unknown"), t("editor.previewView.itemsCount", { count: report.unknownItems })],
                ]}
              />
            </section>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
