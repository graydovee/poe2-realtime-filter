"use client";

import { Fragment, type ReactNode } from "react";

import { parseMarkdown, safeHref, type InlineNode } from "./ai-markdown-parse";

function renderInline(nodes: InlineNode[], keyPrefix: string): ReactNode {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case "text":
        return <Fragment key={key}>{node.text}</Fragment>;
      case "code":
        return (
          <code key={key} className="rounded-sm border border-line bg-bg px-1 font-mono text-[0.9em] text-gold-bright">
            {node.text}
          </code>
        );
      case "strong":
        return (
          <strong key={key} className="font-semibold text-ink">
            {renderInline(node.children, key)}
          </strong>
        );
      case "link": {
        const href = safeHref(node.href);
        if (!href) return <span key={key}>{renderInline(node.children, key)}</span>;
        return (
          <a key={key} href={href} target="_blank" rel="noopener noreferrer" className="text-gold-bright underline underline-offset-2 hover:text-gold-press">
            {renderInline(node.children, key)}
          </a>
        );
      }
    }
  });
}

/** 助手回复的 Markdown 正文。只渲染解析器声明过的语法，不使用 innerHTML。 */
export function AiMarkdown({ text, onCopyCode }: { text: string; onCopyCode?: (code: string) => void }) {
  const blocks = parseMarkdown(text);
  return (
    <div className="min-w-0 space-y-2 text-sm leading-relaxed text-ink">
      {blocks.map((block, index) => {
        const key = `b${index}`;
        switch (block.type) {
          case "paragraph":
            return <p key={key}>{renderInline(block.children, key)}</p>;
          case "heading":
            return (
              <p key={key} className={index === 0 ? "font-semibold text-ink" : "pt-1 font-semibold text-ink"}>
                {renderInline(block.children, key)}
              </p>
            );
          case "list":
            return block.ordered ? (
              <ol key={key} className="list-decimal space-y-1 pl-5">
                {block.items.map((item, itemIndex) => (
                  <li key={`${key}-${itemIndex}`}>{renderInline(item, `${key}-${itemIndex}`)}</li>
                ))}
              </ol>
            ) : (
              <ul key={key} className="list-disc space-y-1 pl-5">
                {block.items.map((item, itemIndex) => (
                  <li key={`${key}-${itemIndex}`}>{renderInline(item, `${key}-${itemIndex}`)}</li>
                ))}
              </ul>
            );
          case "blockquote":
            return (
              <blockquote key={key} className="border-l-2 border-line-strong pl-3 text-ink-muted">
                {renderInline(block.children, key)}
              </blockquote>
            );
          case "code":
            return (
              <div key={key} className="overflow-hidden rounded-md border border-line bg-bg">
                <div className="flex items-center justify-between gap-2 border-b border-line px-2 py-1">
                  <span className="font-mono text-xs text-ink-faint">{block.lang || "text"}</span>
                  {onCopyCode && (
                    <button
                      type="button"
                      onClick={() => onCopyCode(block.text)}
                      className="cursor-pointer text-xs text-ink-muted hover:text-gold-bright"
                    >
                      复制
                    </button>
                  )}
                </div>
                <pre className="max-h-64 overflow-auto p-2 font-mono text-xs text-ink select-text">
                  <code>{block.text}</code>
                </pre>
              </div>
            );
        }
      })}
    </div>
  );
}
