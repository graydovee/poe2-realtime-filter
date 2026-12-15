"use client";

import { useEffect, useRef } from "react";

import { toTraditionalText } from "../../lib/locale";
import { useAppStore } from "../state/store";

const CONVERTIBLE_ATTRS = ["placeholder", "title", "aria-label"] as const;
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "CODE", "PRE"]);

type TextRecord = { raw: string; converted: string };
type AttrRecords = Record<string, TextRecord>;

function isExcludedElement(element: Element | null): boolean {
  let current: Element | null = element;
  while (current) {
    if (SKIP_TAGS.has(current.tagName)) return true;
    if (current.hasAttribute("data-no-locale-convert")) return true;
    if (current.getAttribute("contenteditable") === "true") return true;
    current = current.parentElement;
  }
  return false;
}

export function LocaleProvider() {
  const uiLocale = useAppStore((state) => state.uiLocale);
  const rawTitleRef = useRef<string | null>(null);
  const textRecordsRef = useRef(new WeakMap<Text, TextRecord>());
  const trackedTextsRef = useRef(new Set<Text>());
  const attrRecordsRef = useRef(new WeakMap<Element, AttrRecords>());
  const trackedElementsRef = useRef(new Set<Element>());

  useEffect(() => {
    if (typeof document === "undefined") return;

    if (rawTitleRef.current === null) {
      rawTitleRef.current = document.title;
    }

    document.documentElement.lang = uiLocale;
    document.title = uiLocale === "zh-TW" ? toTraditionalText(rawTitleRef.current) : rawTitleRef.current;

    const textRecords = textRecordsRef.current;
    const trackedTexts = trackedTextsRef.current;
    const attrRecords = attrRecordsRef.current;
    const trackedElements = trackedElementsRef.current;

    if (uiLocale !== "zh-TW") {
      for (const node of trackedTexts) {
        const record = textRecords.get(node);
        if (record && node.isConnected && node.nodeValue === record.converted) {
          node.nodeValue = record.raw;
        }
      }
      trackedTexts.clear();

      for (const element of trackedElements) {
        const records = attrRecords.get(element);
        if (!records || !element.isConnected) continue;
        for (const attr of CONVERTIBLE_ATTRS) {
          const record = records[attr];
          if (record && element.getAttribute(attr) === record.converted) {
            element.setAttribute(attr, record.raw);
          }
        }
      }
      trackedElements.clear();
      return;
    }

    let applying = false;

    const convertTextNode = (node: Text) => {
      if (isExcludedElement(node.parentElement)) return;
      const current = node.nodeValue ?? "";
      if (!current.trim()) return;

      const existing = textRecords.get(node);
      if (existing && current === existing.converted) {
        trackedTexts.add(node);
        return;
      }

      const converted = toTraditionalText(current);
      textRecords.set(node, { raw: current, converted });
      trackedTexts.add(node);
      if (converted !== current) {
        node.nodeValue = converted;
      }
    };

    const convertElementAttrs = (element: Element) => {
      if (element.hasAttribute("data-no-locale-convert")) return;
      if (element.closest("[data-no-locale-convert]")) return;

      let records = attrRecords.get(element);
      for (const attr of CONVERTIBLE_ATTRS) {
        const current = element.getAttribute(attr);
        if (!current) continue;
        const existing = records?.[attr];
        if (existing && current === existing.converted) {
          trackedElements.add(element);
          continue;
        }
        const converted = toTraditionalText(current);
        if (!records) {
          records = {};
          attrRecords.set(element, records);
        }
        records[attr] = { raw: current, converted };
        trackedElements.add(element);
        if (converted !== current) {
          element.setAttribute(attr, converted);
        }
      }
    };

    const walkSubtree = (root: Node) => {
      if (root.nodeType === Node.TEXT_NODE) {
        convertTextNode(root as Text);
        return;
      }
      if (root.nodeType !== Node.ELEMENT_NODE) return;

      const rootEl = root as Element;
      convertElementAttrs(rootEl);

      const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      let node: Node | null = walker.nextNode();
      while (node) {
        if (node.nodeType === Node.TEXT_NODE) {
          convertTextNode(node as Text);
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          convertElementAttrs(node as Element);
        }
        node = walker.nextNode();
      }
    };

    applying = true;
    try {
      if (document.body) walkSubtree(document.body);
    } finally {
      applying = false;
    }

    const observer = new MutationObserver((mutations) => {
      if (applying) return;
      applying = true;
      try {
        for (const mutation of mutations) {
          if (mutation.type === "characterData") {
            if (mutation.target.nodeType === Node.TEXT_NODE) {
              convertTextNode(mutation.target as Text);
            }
          } else if (mutation.type === "attributes") {
            if (mutation.target.nodeType === Node.ELEMENT_NODE) {
              convertElementAttrs(mutation.target as Element);
            }
          } else if (mutation.type === "childList") {
            for (const added of mutation.addedNodes) {
              walkSubtree(added);
            }
          }
        }
      } finally {
        applying = false;
      }
    });

    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: [...CONVERTIBLE_ATTRS],
      });
    }

    return () => {
      observer.disconnect();
    };
  }, [uiLocale]);

  return null;
}
