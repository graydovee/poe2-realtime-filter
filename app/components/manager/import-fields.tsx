"use client";

import { SERVER_LABELS } from "../../../lib/desktop";
import type { GameServer, LeagueCatalog } from "../../../lib/types";
import { Field } from "../ui/field";
import { Input } from "../ui/input";
import { Select } from "../ui/select";

/** 跨服务器导入提示（分享码与方案包共用）。 */
export function ImportServerNotice({ server, current }: { server: GameServer; current: GameServer }) {
  if (server === current) return null;
  return (
    <p className="text-sm leading-relaxed text-ink-muted">
      将导入到{SERVER_LABELS[server]}，导入后切换到这个服务器。
    </p>
  );
}

/** 目标赛季选择框（分享码与方案包共用）：仅在当前版本方案的赛季不在目标服务器列表时显示。 */
export function ImportLeagueField({
  catalog,
  value,
  hint,
  onChange,
}: {
  catalog: LeagueCatalog;
  value: string;
  hint: string;
  onChange: (league: string) => void;
}) {
  if (!catalog.leagues.length) return null;
  return (
    <Field label="导入赛季" hint={hint}>
      <Select
        ariaLabel="导入赛季"
        value={value}
        onValueChange={onChange}
        options={catalog.leagues.map(({ id, label }) => ({ value: id, label }))}
      />
    </Field>
  );
}

/** 方案重名时的名称输入框（分享码与方案包共用）。 */
export function ImportNameField({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled?: boolean;
  onChange: (name: string) => void;
}) {
  return (
    <Field label="本机已有同名方案，改用这个名称">
      <Input
        maxLength={80}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
