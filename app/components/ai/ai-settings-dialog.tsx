"use client";

import { useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, Globe, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { configuredModelFromOption, formatTokenCount, type ConfiguredModel } from "../../../lib/ai";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../hooks/use-i18n";
import { useAppStore } from "../../state/store";
import { AiModelDialog } from "./ai-model-dialog";
import { Badge } from "../ui/badge";
import { Button, IconButton } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { ConfirmDialog } from "../ui/dialog";
import { Field } from "../ui/field";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";

/** AI 设置：配置接口连接、模型列表管理（添加/编辑/从接口同步）、联网搜索与只读 MCP 信息。模型选择、思考强度与执行方式位于对话输入框下方。 */
export function AiSettingsDialog() {
  const { t } = useI18n();
  const open = useAppStore((state) => state.aiSettingsOpen);
  const setOpen = useAppStore((state) => state.setAiSettingsOpen);
  const config = useAppStore((state) => state.aiConfig);
  const saving = useAppStore((state) => state.aiConfigSaving);
  const save = useAppStore((state) => state.saveAiConfig);
  const modelsLoading = useAppStore((state) => state.aiModelsLoading);
  const modelsError = useAppStore((state) => state.aiModelsError);
  const loadModels = useAppStore((state) => state.loadAiModels);
  const testing = useAppStore((state) => state.aiConnectionTesting);
  const testResult = useAppStore((state) => state.aiConnectionResult);
  const test = useAppStore((state) => state.testAiConnection);
  const webTesting = useAppStore((state) => state.aiWebTesting);
  const webTestResult = useAppStore((state) => state.aiWebTestResult);
  const testWeb = useAppStore((state) => state.testAiWebSearch);

  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [configuredModels, setConfiguredModels] = useState<ConfiguredModel[]>([]);
  const [editingModel, setEditingModel] = useState<{ open: boolean; target: ConfiguredModel | null }>({
    open: false,
    target: null,
  });
  const [webSearchEnabled, setWebSearchEnabled] = useState(false);
  const [webApiBaseUrl, setWebApiBaseUrl] = useState("");
  const [webApiKey, setWebApiKey] = useState("");
  const [clearWebKey, setClearWebKey] = useState(false);
  const [formError, setFormError] = useState("");
  const [mcpCopied, setMcpCopied] = useState<"json" | "url" | null>(null);
  const [mcpPreviewOpen, setMcpPreviewOpen] = useState(false);

  // 每次打开时用后端当前配置初始化草稿。
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open && config) {
      setBaseUrl(config.baseUrl);
      setApiKey("");
      setClearKey(false);
      setConfiguredModels(config.models.map((item) => ({ ...item, inputTypes: [...item.inputTypes], capabilities: { ...item.capabilities }, reasoningLevels: [...item.reasoningLevels], reasoningParamMap: { ...item.reasoningParamMap } })));
      setEditingModel({ open: false, target: null });
      setWebSearchEnabled(config.webSearchEnabled);
      setWebApiBaseUrl(config.webApiBaseUrl);
      setWebApiKey("");
      setClearWebKey(false);
      setFormError("");
    }
  }

  const hasAvailableKey = Boolean(apiKey.trim()) || (Boolean(config?.hasApiKey) && !clearKey && !config?.keyDecryptError);

  const syncFromApi = async () => {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey && !(config?.hasApiKey && !clearKey && !config.keyDecryptError)) {
      setFormError(t("ai.settings.needApiKeyForSync"));
      return;
    }
    setFormError("");
    const fetched = await loadModels(baseUrl.trim() || undefined, trimmedKey || undefined);
    if (!fetched?.length) return;
    let added = 0;
    setConfiguredModels((prev) => {
      const existing = new Set(prev.map((item) => item.id));
      const next = [...prev];
      for (const option of fetched) {
        if (!existing.has(option.id)) {
          next.push(configuredModelFromOption(option));
          added += 1;
        }
      }
      return next;
    });
    toast.success(
      added > 0
        ? t("ai.settings.syncAdded", { count: added })
        : t("ai.settings.syncNoneAdded", { count: fetched.length }),
    );
  };

  const handleSaveModel = (model: ConfiguredModel) => {
    setConfiguredModels((prev) => {
      const originalId = editingModel.target?.id;
      if (originalId) {
        return prev.map((entry) => (entry.id === originalId ? model : entry));
      }
      return [...prev, model];
    });
  };

  const close = () => setOpen(false);

  const submit = async () => {
    if (!config) return;
    setFormError("");
    if (configuredModels.length === 0) {
      setFormError(t("ai.settings.modelListEmptyError"));
      return;
    }
    const ok = await save({
      baseUrl: baseUrl.trim(),
      models: configuredModels,
      ...(clearKey ? { clearApiKey: true } : apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      webSearchEnabled,
      webApiBaseUrl: webApiBaseUrl.trim() || "https://api.deepseek.com",
      ...(clearWebKey ? { clearWebApiKey: true } : webApiKey.trim() ? { webApiKey: webApiKey.trim() } : {}),
    });
    if (ok) close();
  };

  const mcpUrl = config?.mcpUrl ?? "http://127.0.0.1:17432/mcp";
  const mcpSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            "poe2-realtime-filter": {
              type: "http",
              url: mcpUrl,
            },
          },
        },
        null,
        2,
      ),
    [mcpUrl],
  );

  const copyMcp = async (kind: "json" | "url") => {
    try {
      await navigator.clipboard.writeText(kind === "json" ? mcpSnippet : mcpUrl);
      setMcpCopied(kind);
      window.setTimeout(() => setMcpCopied((cur) => (cur === kind ? null : cur)), 1600);
    } catch {
      setFormError(t("ai.settings.clipboardError"));
    }
  };

  const isConnectionOk = Boolean(testResult && /^(连接正常|連接正常|Connection OK|Connected)/i.test(testResult));
  const isWebOk = Boolean(webTestResult && /^(联网搜索|聯網搜尋|Web search)/i.test(webTestResult));

  return (
    <>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        busy={saving}
        title={t("ai.settings.title")}
        description={t("ai.settings.description")}
        footer={
          <>
            <Button disabled={saving} onClick={close}>
              {t("ai.settings.cancel")}
            </Button>
            <Button variant="primary" disabled={saving} onClick={() => void submit()}>
              {saving ? t("ai.settings.saving") : t("ai.settings.save")}
            </Button>
          </>
        }
      >
        <div className="grid gap-4">
          {config?.keyDecryptError && (
            <p role="alert" className="rounded-md border border-ember/35 bg-ember/8 px-3 py-2 text-xs text-ember">
              {t("ai.settings.keyDecryptError")}
            </p>
          )}
          <Field label={t("ai.settings.apiBaseUrl")} hint={t("ai.settings.apiBaseUrlHint")}>
            <Input value={baseUrl} disabled={saving} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.deepseek.com" />
          </Field>
          <Field
            label={t("ai.settings.apiKey")}
            hint={config?.hasApiKey && !apiKey && !clearKey ? t("ai.settings.apiKeySavedHint", { mask: config.apiKeyMask }) : t("ai.settings.apiKeyHint")}
          >
            <Input
              type="password"
              value={apiKey}
              disabled={saving || clearKey}
              autoComplete="off"
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={config?.hasApiKey ? "••••••••" : "sk-…"}
            />
          </Field>
          {config?.hasApiKey && (
            <div className="flex items-center gap-2">
              <Checkbox
                checked={clearKey}
                disabled={saving}
                onCheckedChange={(checked) => setClearKey(checked === true)}
                aria-label={t("ai.settings.clearApiKey")}
              />
              <label className="text-xs text-ink-muted">{t("ai.settings.clearApiKey")}</label>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Button disabled={saving || testing} onClick={() => void test(baseUrl, apiKey || undefined, configuredModels[0]?.id)}>
              {testing ? t("ai.settings.testing") : t("ai.settings.testConnection")}
              {!testing && <RefreshCw aria-hidden="true" className="text-ink-muted" />}
            </Button>
            {testResult && (
              <span role="status" className={isConnectionOk ? "text-xs text-sage" : "text-xs text-ember"}>
                {testResult}
              </span>
            )}
          </div>

          {/* 模型列表管理：支持添加/编辑/删除与从接口同步元数据。 */}
          <div className="space-y-2.5 rounded-md border border-line bg-surface-2/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink">{t("ai.settings.modelListHeading", { count: configuredModels.length })}</span>
              <div className="flex items-center gap-1.5">
                <Button size="sm" variant="ghost" disabled={saving || modelsLoading || !hasAvailableKey} onClick={() => void syncFromApi()}>
                  <RefreshCw aria-hidden="true" className={cn(modelsLoading && "animate-spin")} />
                  {modelsLoading ? t("ai.settings.syncing") : t("ai.settings.syncFromApi")}
                </Button>
                <Button size="sm" disabled={saving} onClick={() => setEditingModel({ open: true, target: null })}>
                  <Plus aria-hidden="true" />
                  {t("ai.settings.addModel")}
                </Button>
              </div>
            </div>
            {modelsError && (
              <p role="alert" className="text-xs text-ember">
                {modelsError}
              </p>
            )}
            <ul className="flex max-h-52 flex-col gap-1.5 overflow-y-auto">
              {configuredModels.map((entry) => {
                const ctx = formatTokenCount(entry.contextWindow);
                return (
                  <li key={entry.id} className="flex min-w-0 items-center gap-2 rounded-md border border-line bg-surface px-2.5 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="min-w-0 truncate text-sm font-medium text-ink">{entry.name || entry.id}</span>
                        {entry.name && entry.name !== entry.id && (
                          <span className="shrink-0 font-mono text-xs text-ink-faint">{entry.id}</span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {ctx && <Badge tone="muted">{t("ai.settings.contextBadge", { ctx })}</Badge>}
                        {entry.capabilities.nativeWebSearch && <Badge tone="sage">{t("ai.settings.nativeWebBadge")}</Badge>}
                        {entry.reasoningLevels.length > 0 && <Badge tone="muted">{t("ai.settings.reasoningBadge", { count: entry.reasoningLevels.length })}</Badge>}
                      </div>
                    </div>
                    <IconButton
                      label={t("ai.settings.editModelAria", { name: entry.name || entry.id })}
                      size="icon-sm"
                      disabled={saving}
                      onClick={() => setEditingModel({ open: true, target: entry })}
                      className="text-ink-muted"
                    >
                      <Pencil aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      label={t("ai.settings.deleteModelAria", { name: entry.name || entry.id })}
                      size="icon-sm"
                      disabled={saving || configuredModels.length <= 1}
                      onClick={() => setConfiguredModels((prev) => prev.filter((item) => item.id !== entry.id))}
                      className="text-ink-muted hover:text-ember"
                    >
                      <Trash2 aria-hidden="true" />
                    </IconButton>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* 联网搜索：开关控制，模型声明「原生联网搜索」时优先使用内置检索，否则调用网络 API。 */}
          <div className="space-y-3 rounded-md border border-line bg-surface-2/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Switch checked={webSearchEnabled} disabled={saving} onCheckedChange={setWebSearchEnabled} label={t("ai.settings.enableWebSearch")} />
              {webSearchEnabled && (
                <Badge tone="sage">
                  <Globe aria-hidden="true" className="mr-1 size-3" />
                  {t("ai.settings.preferNativeWeb")}
                </Badge>
              )}
            </div>
            <p className="text-xs leading-relaxed text-ink-faint">{t("ai.settings.webSearchDesc")}</p>
            {webSearchEnabled && (
              <div className="grid gap-3 border-t border-line pt-3">
                {config?.webKeyDecryptError && (
                  <p role="alert" className="rounded-md border border-ember/35 bg-ember/8 px-3 py-2 text-xs text-ember">
                    {t("ai.settings.webKeyDecryptError")}
                  </p>
                )}
                <Field label={t("ai.settings.webApiBaseUrl")} hint={t("ai.settings.webApiBaseUrlHint")}>
                  <Input
                    value={webApiBaseUrl}
                    disabled={saving}
                    onChange={(event) => setWebApiBaseUrl(event.target.value)}
                    placeholder="https://api.deepseek.com"
                  />
                </Field>
                <Field
                  label={t("ai.settings.webApiKey")}
                  hint={
                    config?.hasWebApiKey && !webApiKey && !clearWebKey
                      ? t("ai.settings.webApiKeySavedHint", { mask: config.webApiKeyMask })
                      : t("ai.settings.webApiKeyHint")
                  }
                >
                  <Input
                    type="password"
                    value={webApiKey}
                    disabled={saving || clearWebKey}
                    autoComplete="off"
                    onChange={(event) => setWebApiKey(event.target.value)}
                    placeholder={config?.hasWebApiKey ? "••••••••" : t("ai.settings.webApiKeyPlaceholder")}
                  />
                </Field>
                {config?.hasWebApiKey && (
                  <div className="flex items-center gap-2">
                    <Checkbox
                      checked={clearWebKey}
                      disabled={saving}
                      onCheckedChange={(checked) => setClearWebKey(checked === true)}
                      aria-label={t("ai.settings.clearWebApiKey")}
                    />
                    <label className="text-xs text-ink-muted">{t("ai.settings.clearWebApiKey")}</label>
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    disabled={saving || webTesting}
                    onClick={() => void testWeb(webApiBaseUrl, webApiKey || undefined, baseUrl, apiKey || undefined)}
                  >
                    {webTesting ? t("ai.settings.testing") : t("ai.settings.testWebApi")}
                    {!webTesting && <RefreshCw aria-hidden="true" className="text-ink-muted" />}
                  </Button>
                  {webTestResult && (
                    <span role="status" className={isWebOk ? "text-xs text-sage" : "text-xs text-ember"}>
                      {webTestResult}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 只读 MCP 信息：默认随本工具运行，供本机其他外部 Agent 一键复制接入。 */}
          <div className="space-y-2 rounded-md border border-line bg-surface-2/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-ink">PoE2 Filter MCP</span>
                <Badge tone={config?.mcpUrl ? "sage" : "muted"}>{config?.mcpUrl ? t("ai.settings.mcpRunning") : t("ai.settings.mcpStarting")}</Badge>
              </div>
              <span className="font-mono text-xs text-ink-muted select-all">{mcpUrl}</span>
            </div>
            <p className="text-xs leading-relaxed text-ink-faint">{t("ai.settings.mcpDesc")}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => void copyMcp("json")}>
                {mcpCopied === "json" ? <Check aria-hidden="true" className="text-sage" /> : <Copy aria-hidden="true" />}
                {mcpCopied === "json" ? t("ai.settings.copiedConfig") : t("ai.settings.copyMcpConfig")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void copyMcp("url")}>
                {mcpCopied === "url" ? <Check aria-hidden="true" className="text-sage" /> : <Copy aria-hidden="true" />}
                {mcpCopied === "url" ? t("ai.settings.copiedUrl") : t("ai.settings.copyUrl")}
              </Button>
              <button
                type="button"
                aria-expanded={mcpPreviewOpen}
                onClick={() => setMcpPreviewOpen(!mcpPreviewOpen)}
                className="ml-auto inline-flex cursor-pointer items-center gap-1 text-xs text-ink-faint hover:text-gold-bright"
              >
                {mcpPreviewOpen ? <ChevronDown aria-hidden="true" className="size-3.5" /> : <ChevronRight aria-hidden="true" className="size-3.5" />}
                {mcpPreviewOpen ? t("ai.settings.hideJson") : t("ai.settings.viewJson")}
              </button>
            </div>
            {mcpPreviewOpen && (
              <pre className="max-h-40 overflow-auto rounded-sm border border-line bg-bg p-2 font-mono text-xs text-ink select-text">
                {mcpSnippet}
              </pre>
            )}
          </div>
          {formError && (
            <p role="alert" className="text-xs text-ember">
              {formError}
            </p>
          )}
        </div>
      </ConfirmDialog>

      <AiModelDialog
        open={editingModel.open}
        initial={editingModel.target}
        existingIds={configuredModels.map((entry) => entry.id)}
        onOpenChange={(next) => setEditingModel((prev) => ({ ...prev, open: next }))}
        onSave={handleSaveModel}
      />
    </>
  );
}
