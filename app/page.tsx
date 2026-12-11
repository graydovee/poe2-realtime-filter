"use client";

import { useEffect } from "react";

import { AnnouncementDialog } from "./components/announcement-dialog";
import { CommandPalette } from "./components/command-palette";
import { EditorWorkspace } from "./components/editor/editor-workspace";
import { AppFrame } from "./components/layout/app-frame";
import { SchemeLibrary } from "./components/manager/scheme-library";
import { RegexWorkspace } from "./components/regex/regex-workspace";
import { useAppShortcuts } from "./hooks/use-shortcuts";
import { useAppBridge } from "./state/bridge";
import { useAppStore } from "./state/store";

function CurrentView() {
  const view = useAppStore((state) => state.view);
  if (view === "manager") return <SchemeLibrary key="manager" />;
  if (view === "regex") return <RegexWorkspace key="regex" />;
  return <EditorWorkspace key="editor" />;
}

export default function HomePage() {
  const view = useAppStore((state) => state.view);
  useAppBridge();
  useAppShortcuts();

  // 切换视图后回到顶部。
  useEffect(() => {
    document.getElementById("main")?.scrollTo(0, 0);
  }, [view]);

  return (
    <AppFrame>
      <CurrentView />
      <CommandPalette />
      <AnnouncementDialog />
    </AppFrame>
  );
}
