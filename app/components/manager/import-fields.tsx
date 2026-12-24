"use client";

import { getServerLabel } from "../../../lib/desktop";
import type { GameServer, LeagueCatalog } from "../../../lib/types";
import { useI18n } from "../../hooks/use-i18n";
import { Field } from "../ui/field";
import { Input } from "../ui/input";
import { Select } from "../ui/select";

/** 跨服务器导入提示（分享码与方案包共用）。 */
export function ImportServerNotice({ server, current }: { server: GameServer; current: GameServer }) {
  const { t, locale } = useI18n();
  if (server === current) return null;
  return (
    <p className="text-sm leading-relaxed text-ink-muted">
      {t("manager.importFields.serverNotice", { server: getServerLabel(server, locale) })}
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
  const { t } = useI18n();
  if (!catalog.leagues.length) return null;
  return (
    <Field label={t("manager.importFields.leagueLabel")} hint={hint}>
      <Select
        ariaLabel={t("manager.importFields.leagueLabel")}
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
  const { t } = useI18n();
  return (
    <Field label={t("manager.importFields.conflictNameLabel")}>
      <Input
        maxLength={80}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
