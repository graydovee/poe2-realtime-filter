"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Square, Volume2 } from "lucide-react";

import { cn } from "../../lib/cn";
import { readSound } from "../../lib/desktop";
import { librarySoundKey } from "../../lib/sound-library";
import type { BaseFilter, PresetSound } from "../../lib/types";
import { useI18n } from "../hooks/use-i18n";
import { useAppStore } from "../state/store";
import { Button } from "./ui/button";
import { Tooltip } from "./ui/tooltip";

/** 游戏内置音效的本地副本命名：public/sounds/alert-sound-1.mp3（也支持 ogg/wav）。 */
const ALERT_EXTENSIONS = ["mp3", "ogg", "wav"];

/** 全局单实例试听控制：开始新的试听前先停止正在播放的那一条，避免多行音效重叠。 */
let activePreviewStop: (() => void) | null = null;

async function hasBuiltinFile(id: number) {
  for (const extension of ALERT_EXTENSIONS) {
    try {
      const response = await fetch("/sounds/alert-sound-" + id + "." + extension, { method: "HEAD" });
      if (response.ok) return "/sounds/alert-sound-" + id + "." + extension;
    } catch {
      // 静态文件不存在时继续尝试下一个扩展名。
    }
  }
  return undefined;
}

/** 试听一条规则或自定义音效条目的音效；再次点击停止。 */
export function SoundPreviewButton({
  sound,
  file,
  base,
  muted,
  iconOnly = false,
  className,
}: {
  sound?: PresetSound;
  file?: File;
  base?: BaseFilter;
  muted?: boolean;
  iconOnly?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const schemeId = useAppStore((state) => state.schemeId);
  const storedSoundMeta = useAppStore((state) => state.storedSoundMeta);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [builtinSource, setBuiltinSource] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (sound?.type !== "builtin") {
      setChecked(false);
      setBuiltinSource(null);
      return;
    }
    let cancelled = false;
    setChecked(false);
    void hasBuiltinFile(sound.id).then((source) => {
      if (cancelled) return;
      setBuiltinSource(source ?? null);
      setChecked(true);
    });
    return () => {
      cancelled = true;
    };
  }, [sound]);

  const stop = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    if (activePreviewStop === stop) activePreviewStop = null;
    setPlaying(false);
  }, []);

  useEffect(() => stop, [stop]);

  async function play() {
    if (muted || !sound) return;
    if (playing) {
      stop();
      return;
    }
    if (activePreviewStop && activePreviewStop !== stop) activePreviewStop();

    let source: string | undefined;
    if (sound.type === "builtin") source = builtinSource ?? undefined;
    else if (sound.type === "custom" && file) {
      const url = URL.createObjectURL(file);
      urlRef.current = url;
      source = url;
    } else if (sound.type === "custom" && schemeId && storedSoundMeta[sound.fileName] && !storedSoundMeta[sound.fileName].missing) {
      try {
        const loaded = await readSound(sound.fileName, schemeId);
        useAppStore.setState((state) => ({
          customSounds: { ...state.customSounds, [librarySoundKey(sound.fileName)]: loaded },
        }));
        source = URL.createObjectURL(loaded);
        urlRef.current = source;
      } catch {
        return;
      }
    } else if ((sound.type === "neversink" || sound.type === "baseline") && base) {
      try {
        source = URL.createObjectURL(
          await readSound(sound.type === "baseline" ? `@poe2rf-baseline/${sound.fileName.split(";")[0]}` : sound.fileName, undefined, base),
        );
        urlRef.current = source;
      } catch {
        return;
      }
    }
    if (!source) return;
    const audio = new Audio(source);
    const rawVolume =
      sound.type === "builtin" || sound.type === "baseline" || sound.type === "custom"
        ? sound.volume ?? 300
        : 300;
    audio.volume = Math.max(0, Math.min(1, rawVolume / 300));
    const finish = () => {
      if (urlRef.current) {
        URL.revokeObjectURL(urlRef.current);
        urlRef.current = null;
      }
      audioRef.current = null;
      if (activePreviewStop === stop) activePreviewStop = null;
      setPlaying(false);
    };
    audio.onended = finish;
    audio.onerror = finish;
    audioRef.current = audio;
    activePreviewStop = stop;
    setPlaying(true);
    try {
      await audio.play();
    } catch {
      finish();
    }
  }

  const hasStoredCustom = Boolean(
    sound?.type === "custom" && schemeId && storedSoundMeta[sound.fileName] && !storedSoundMeta[sound.fileName].missing,
  );
  const missingBuiltin = !muted && sound?.type === "builtin" && checked && !builtinSource;
  const missingCustom = !muted && sound?.type === "custom" && !file && !hasStoredCustom;
  const disabled = Boolean(muted) || !sound || missingBuiltin || missingCustom;
  const hint = muted
    ? t("editor.unifiedSound.mutedTip")
    : !sound
      ? t("editor.sound.inheritBase")
      : sound.type === "builtin"
        ? missingBuiltin
          ? t("editor.sound.missingBuiltin", { id: sound.id })
          : t("editor.sound.builtin", { id: sound.id })
        : missingCustom
          ? t("editor.unifiedSound.missingFileTip", { file: sound.fileName })
          : sound.fileName;

  return (
    <div className={className}>
      <Tooltip label={hint}>
        <span className="inline-flex">
          <Button
            variant="secondary"
            size={iconOnly ? "icon-sm" : "sm"}
            onClick={() => void play()}
            disabled={disabled || (!muted && sound?.type === "builtin" && !checked)}
            aria-label={playing ? t("editor.sound.stopAria") : t("editor.sound.playAria")}
            className={cn(iconOnly && playing && "border-gold/50 bg-gold/10 text-gold-bright")}
          >
            {playing ? <Square aria-hidden="true" className="size-3" /> : <Volume2 aria-hidden="true" className={iconOnly ? "size-3.5" : undefined} />}
            {!iconOnly && (playing ? t("editor.sound.stop") : t("editor.sound.play"))}
          </Button>
        </span>
      </Tooltip>
    </div>
  );
}
