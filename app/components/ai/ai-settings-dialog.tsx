"use client";

import { useMemo, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, Globe, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { configuredModelFromOption, formatTokenCount, type ConfiguredModel } from "../../../lib/ai";
import { cn } from "../../../lib/cn";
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
      setFormError("请先填写 API 密钥再从接口同步模型");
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
    toast.success(added > 0 ? `已从接口新增 ${added} 个模型，保存设置后生效` : `接口返回的 ${fetched.length} 个模型均已在列表中`);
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
      setFormError("模型列表不能为空，请至少保留一个模型");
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
      setFormError("剪贴板不可用，请展开配置后手动复制");
    }
  };

  return (
    <>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        busy={saving}
        title="AI 设置"
        description="配置 OpenAI Responses API 连接、模型列表与联网搜索；当前使用的模型、思考强度与执行方式直接在对话输入框下方切换。"
        footer={
          <>
            <Button disabled={saving} onClick={close}>
              取消
            </Button>
            <Button variant="primary" disabled={saving} onClick={() => void submit()}>
              {saving ? "保存中…" : "保存"}
            </Button>
          </>
        }
      >
        <div className="grid gap-4">
          {config?.keyDecryptError && (
            <p role="alert" className="rounded-md border border-ember/35 bg-ember/8 px-3 py-2 text-xs text-ember">
              本地保存的密钥无法解密（可能更换了 Windows 账户），请重新填写。
            </p>
          )}
          <Field label="API 地址" hint="默认使用 DeepSeek 官方接口（https://api.deepseek.com），也兼容其他 OpenAI Responses API 地址。">
            <Input value={baseUrl} disabled={saving} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.deepseek.com" />
          </Field>
          <Field label="API 密钥" hint={config?.hasApiKey && !apiKey && !clearKey ? `已保存：${config.apiKeyMask}。留空保持不变。` : "密钥按当前 Windows 账户 DPAPI 加密保存在本机。"}>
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
                aria-label="清除已保存的密钥"
              />
              <label className="text-xs text-ink-muted">清除已保存的密钥</label>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Button disabled={saving || testing} onClick={() => void test(baseUrl, apiKey || undefined, configuredModels[0]?.id)}>
              {testing ? "测试中…" : "测试连接"}
              {!testing && <RefreshCw aria-hidden="true" className="text-ink-muted" />}
            </Button>
            {testResult && (
              <span role="status" className={testResult.startsWith("连接正常") ? "text-xs text-sage" : "text-xs text-ember"}>
                {testResult}
              </span>
            )}
          </div>

          {/* 模型列表管理：支持添加/编辑/删除与从接口同步元数据。 */}
          <div className="space-y-2.5 rounded-md border border-line bg-surface-2/50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink">模型列表（{configuredModels.length}）</span>
              <div className="flex items-center gap-1.5">
                <Button size="sm" variant="ghost" disabled={saving || modelsLoading || !hasAvailableKey} onClick={() => void syncFromApi()}>
                  <RefreshCw aria-hidden="true" className={cn(modelsLoading && "animate-spin")} />
                  {modelsLoading ? "同步中…" : "从接口同步"}
                </Button>
                <Button size="sm" disabled={saving} onClick={() => setEditingModel({ open: true, target: null })}>
                  <Plus aria-hidden="true" />
                  添加模型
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
                        {ctx && <Badge tone="muted">{ctx} 上下文</Badge>}
                        {entry.capabilities.nativeWebSearch && <Badge tone="sage">原生联网</Badge>}
                        {entry.reasoningLevels.length > 0 && <Badge tone="muted">{entry.reasoningLevels.length} 档思考</Badge>}
                      </div>
                    </div>
                    <IconButton
                      label={`编辑模型 ${entry.name || entry.id}`}
                      size="icon-sm"
                      disabled={saving}
                      onClick={() => setEditingModel({ open: true, target: entry })}
                      className="text-ink-muted"
                    >
                      <Pencil aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      label={`删除模型 ${entry.name || entry.id}`}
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
              <Switch checked={webSearchEnabled} disabled={saving} onCheckedChange={setWebSearchEnabled} label="启用联网搜索" />
              {webSearchEnabled && (
                <Badge tone="sage">
                  <Globe aria-hidden="true" className="mr-1 size-3" />
                  优先模型原生联网
                </Badge>
              )}
            </div>
            <p className="text-xs leading-relaxed text-ink-faint">
              开启后助手可检索《流放之路 2》补丁、攻略与百科网页；当前模型勾选「原生联网搜索」时优先使用模型内置检索，否则调用下方网络 API。关闭后不提供任何联网工具。
            </p>
            {webSearchEnabled && (
              <div className="grid gap-3 border-t border-line pt-3">
                {config?.webKeyDecryptError && (
                  <p role="alert" className="rounded-md border border-ember/35 bg-ember/8 px-3 py-2 text-xs text-ember">
                    本地保存的网络 API 密钥无法解密，请重新填写。
                  </p>
                )}
                <Field label="网络 API 地址" hint="默认使用 DeepSeek Search / Fetch API（/v1/tools/search 与 /v1/tools/fetch）。">
                  <Input
                    value={webApiBaseUrl}
                    disabled={saving}
                    onChange={(event) => setWebApiBaseUrl(event.target.value)}
                    placeholder="https://api.deepseek.com"
                  />
                </Field>
                <Field
                  label="网络 API 密钥"
                  hint={
                    config?.hasWebApiKey && !webApiKey && !clearWebKey
                      ? `已单独保存：${config.webApiKeyMask}。留空保持不变。`
                      : "留空且地址与上方模型接口同域时自动复用模型密钥；使用独立网络接口时请单独填写。"
                  }
                >
                  <Input
                    type="password"
                    value={webApiKey}
                    disabled={saving || clearWebKey}
                    autoComplete="off"
                    onChange={(event) => setWebApiKey(event.target.value)}
                    placeholder={config?.hasWebApiKey ? "••••••••" : "留空复用同域模型密钥，或填写独立密钥"}
                  />
                </Field>
                {config?.hasWebApiKey && (
                  <div className="flex items-center gap-2">
                    <Checkbox
                      checked={clearWebKey}
                      disabled={saving}
                      onCheckedChange={(checked) => setClearWebKey(checked === true)}
                      aria-label="清除已保存的网络 API 密钥"
                    />
                    <label className="text-xs text-ink-muted">清除已保存的网络 API 密钥</label>
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    disabled={saving || webTesting}
                    onClick={() => void testWeb(webApiBaseUrl, webApiKey || undefined, baseUrl, apiKey || undefined)}
                  >
                    {webTesting ? "测试中…" : "测试联网 API"}
                    {!webTesting && <RefreshCw aria-hidden="true" className="text-ink-muted" />}
                  </Button>
                  {webTestResult && (
                    <span role="status" className={webTestResult.startsWith("联网搜索") ? "text-xs text-sage" : "text-xs text-ember"}>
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
                <Badge tone={config?.mcpUrl ? "sage" : "muted"}>{config?.mcpUrl ? "运行中" : "启动中"}</Badge>
              </div>
              <span className="font-mono text-xs text-ink-muted select-all">{mcpUrl}</span>
            </div>
            <p className="text-xs leading-relaxed text-ink-faint">
              随本工具自动开启，内置助手与本机其他外部 Agent 共用此接口；删除方案或改动游戏过滤器遵循输入框下方的执行方式。
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => void copyMcp("json")}>
                {mcpCopied === "json" ? <Check aria-hidden="true" className="text-sage" /> : <Copy aria-hidden="true" />}
                {mcpCopied === "json" ? "已复制配置" : "复制 MCP 配置"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void copyMcp("url")}>
                {mcpCopied === "url" ? <Check aria-hidden="true" className="text-sage" /> : <Copy aria-hidden="true" />}
                {mcpCopied === "url" ? "已复制地址" : "复制地址"}
              </Button>
              <button
                type="button"
                aria-expanded={mcpPreviewOpen}
                onClick={() => setMcpPreviewOpen(!mcpPreviewOpen)}
                className="ml-auto inline-flex cursor-pointer items-center gap-1 text-xs text-ink-faint hover:text-gold-bright"
              >
                {mcpPreviewOpen ? <ChevronDown aria-hidden="true" className="size-3.5" /> : <ChevronRight aria-hidden="true" className="size-3.5" />}
                {mcpPreviewOpen ? "收起 JSON" : "查看 JSON"}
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
