import { setIcon } from "obsidian";
import { t } from "./i18n";

const MAX_PREVIEW_HIGHLIGHTS = 2_000;
const INPUT_DEBOUNCE_MS = 80;
const FIND_STYLE_ID = "moonxi-find-injected-style";
const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "TEXTAREA",
  "INPUT",
  "SELECT",
  "OPTION",
  "SVG",
]);

export interface FindBarHost {
  getMode: () => "preview" | "source";
  isStrictSandbox: () => boolean;
  getIframe: () => HTMLIFrameElement | null;
  getIframeDocument: () => Document | null;
  getSourceEditor: () => HTMLTextAreaElement | null;
  onCloseRestoreFocus?: () => void;
}

interface SourceMatchRange {
  start: number;
  end: number;
}

export class HtmlFindBar {
  private readonly host: FindBarHost;
  private readonly barEl: HTMLDivElement;
  private readonly inputEl: HTMLInputElement;
  private readonly countEl: HTMLSpanElement;
  private readonly prevBtn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;

  private visible = false;
  private debounceTimer: number | null = null;
  private previewMarks: HTMLElement[] = [];
  private sourceRanges: SourceMatchRange[] = [];
  private totalCount = 0;
  private activeIndex = -1;

  constructor(containerEl: HTMLElement, host: FindBarHost) {
    this.host = host;
    const strings = t();

    this.barEl = containerEl.createDiv({
      cls: "moonxi-find-bar is-hidden",
      attr: { role: "search" },
    });

    this.inputEl = this.barEl.createEl("input", {
      type: "text",
      cls: "moonxi-find-input",
      placeholder: strings.findPlaceholder,
      attr: {
        "aria-label": strings.findPlaceholder,
        spellcheck: "false",
      },
    });

    this.countEl = this.barEl.createSpan({
      cls: "moonxi-find-count",
      text: "0 / 0",
    });

    this.prevBtn = this.barEl.createEl("button", {
      cls: "clickable-icon moonxi-find-btn",
      attr: {
        type: "button",
        "aria-label": strings.findPrev,
      },
    });
    setIcon(this.prevBtn, "chevron-up");

    this.nextBtn = this.barEl.createEl("button", {
      cls: "clickable-icon moonxi-find-btn",
      attr: {
        type: "button",
        "aria-label": strings.findNext,
      },
    });
    setIcon(this.nextBtn, "chevron-down");

    this.closeBtn = this.barEl.createEl("button", {
      cls: "clickable-icon moonxi-find-btn",
      attr: {
        type: "button",
        "aria-label": strings.findClose,
      },
    });
    setIcon(this.closeBtn, "x");

    this.bindEvents();
  }

  private bindEvents(): void {
    this.inputEl.addEventListener("input", () => {
      this.scheduleSearch();
    });

    this.inputEl.addEventListener("keydown", (evt: KeyboardEvent) => {
      if (evt.key === "Escape") {
        evt.preventDefault();
        evt.stopPropagation();
        this.close();
        return;
      }
      if (evt.key === "Enter") {
        evt.preventDefault();
        evt.stopPropagation();
        if (this.debounceTimer !== null) {
          window.clearTimeout(this.debounceTimer);
          this.debounceTimer = null;
          this.runSearch();
        } else {
          this.step(evt.shiftKey ? -1 : 1);
        }
      }
    });

    this.prevBtn.addEventListener("click", () => {
      this.step(-1);
      this.inputEl.focus();
    });

    this.nextBtn.addEventListener("click", () => {
      this.step(1);
      this.inputEl.focus();
    });

    this.closeBtn.addEventListener("click", () => {
      this.close();
    });
  }

  public isOpen(): boolean {
    return this.visible;
  }

  public getElement(): HTMLElement {
    return this.barEl;
  }

  public open(prefill?: string): void {
    const strings = t();
    this.inputEl.placeholder = strings.findPlaceholder;
    this.visible = true;
    this.barEl.removeClass("is-hidden");
    this.barEl.addClass("is-open");

    if (typeof prefill === "string" && prefill.trim().length > 0 && prefill.length <= 120) {
      this.inputEl.value = prefill.trim();
    }

    this.runSearch();
    this.inputEl.focus();
    this.inputEl.select();
  }

  public close(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    const wasVisible = this.visible;
    this.visible = false;
    this.barEl.removeClass("is-open");
    this.barEl.addClass("is-hidden");
    this.clearHighlights();
    this.sourceRanges = [];
    this.totalCount = 0;
    this.activeIndex = -1;
    this.updateCountLabel();
    if (wasVisible) {
      this.host.onCloseRestoreFocus?.();
    }
  }

  public refreshForNewContent(): void {
    if (!this.visible) {
      this.previewMarks = [];
      this.sourceRanges = [];
      this.totalCount = 0;
      this.activeIndex = -1;
      return;
    }
    this.runSearch();
  }

  public destroy(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.clearHighlights();
    this.barEl.detach();
  }

  private scheduleSearch(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      this.runSearch();
    }, INPUT_DEBOUNCE_MS);
  }

  private runSearch(): void {
    const query = this.inputEl.value;
    this.clearHighlights();
    this.sourceRanges = [];
    this.totalCount = 0;
    this.activeIndex = -1;

    const mode = this.host.getMode();
    if (mode === "preview" && this.host.isStrictSandbox()) {
      this.countEl.setText(t().strictSandboxFindHint);
      return;
    }

    if (!query) {
      this.updateCountLabel();
      return;
    }

    if (mode === "preview") {
      this.searchInPreview(query);
    } else {
      this.searchInSource(query);
    }
  }

  private searchInPreview(query: string): void {
    const doc = this.host.getIframeDocument();
    if (!doc || !doc.body) {
      this.updateCountLabel();
      return;
    }

    this.ensurePreviewHighlightStyle();

    const needle = query.toLowerCase();
    const needleLen = needle.length;
    if (needleLen === 0) {
      this.updateCountLabel();
      return;
    }

    const textNodes: Text[] = [];
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let current = walker.nextNode();
    while (current) {
      const parent = current.parentElement;
      if (
        parent &&
        !SKIP_TAGS.has(parent.tagName.toUpperCase()) &&
        !parent.closest("script, style, noscript, template, svg, mark.moonxi-find-hit")
      ) {
        const val = current.nodeValue ?? "";
        if (val.toLowerCase().includes(needle)) {
          textNodes.push(current as Text);
        }
      }
      current = walker.nextNode();
    }

    const marks: HTMLElement[] = [];
    let totalFound = 0;

    for (const textNode of textNodes) {
      const raw = textNode.nodeValue ?? "";
      const lower = raw.toLowerCase();
      let cursor = 0;
      let hitPos = lower.indexOf(needle, cursor);
      if (hitPos < 0) {
        continue;
      }

      const frag = doc.adoptNode(createFragment());
      while (hitPos >= 0) {
        totalFound += 1;
        if (hitPos > cursor) {
          frag.appendChild(doc.createTextNode(raw.slice(cursor, hitPos)));
        }
        const matchedText = raw.slice(hitPos, hitPos + needleLen);
        if (marks.length < MAX_PREVIEW_HIGHLIGHTS) {
          const mark = doc.adoptNode(
            createEl("mark", {
              cls: "moonxi-find-hit",
              text: matchedText,
            }),
          );
          frag.appendChild(mark);
          marks.push(mark);
        } else {
          frag.appendChild(doc.createTextNode(matchedText));
        }
        cursor = hitPos + needleLen;
        hitPos = lower.indexOf(needle, cursor);
      }

      if (cursor < raw.length) {
        frag.appendChild(doc.createTextNode(raw.slice(cursor)));
      }

      textNode.parentNode?.replaceChild(frag, textNode);
    }

    this.previewMarks = marks;
    this.totalCount = totalFound;
    if (marks.length > 0) {
      this.activeIndex = 0;
      this.activateCurrentMatch(false);
    } else {
      this.updateCountLabel();
    }
  }

  private searchInSource(query: string): void {
    const textarea = this.host.getSourceEditor();
    if (!textarea) {
      this.updateCountLabel();
      return;
    }

    const needle = query.toLowerCase();
    const needleLen = needle.length;
    const hay = textarea.value.toLowerCase();
    const ranges: SourceMatchRange[] = [];

    let idx = hay.indexOf(needle, 0);
    while (idx >= 0) {
      ranges.push({ start: idx, end: idx + needleLen });
      idx = hay.indexOf(needle, idx + Math.max(1, needleLen));
    }

    this.sourceRanges = ranges;
    this.totalCount = ranges.length;
    if (ranges.length > 0) {
      this.activeIndex = 0;
      this.activateCurrentMatch(false);
    } else {
      this.updateCountLabel();
    }
  }

  public step(delta: 1 | -1): void {
    const mode = this.host.getMode();
    const navigableLen =
      mode === "preview" ? this.previewMarks.length : this.sourceRanges.length;
    if (navigableLen === 0) {
      this.updateCountLabel();
      return;
    }
    this.activeIndex = (this.activeIndex + delta + navigableLen) % navigableLen;
    this.activateCurrentMatch(true);
  }

  private activateCurrentMatch(fromNavigation: boolean): void {
    const mode = this.host.getMode();
    if (mode === "preview") {
      for (let i = 0; i < this.previewMarks.length; i++) {
        const mark = this.previewMarks[i];
        if (!mark) {
          continue;
        }
        if (i === this.activeIndex) {
          mark.setAttribute("data-active", "true");
          mark.scrollIntoView({
            behavior: "smooth",
            block: "center",
            inline: "nearest",
          });
        } else if (mark.hasAttribute("data-active")) {
          mark.removeAttribute("data-active");
        }
      }
    } else {
      const textarea = this.host.getSourceEditor();
      const range = this.sourceRanges[this.activeIndex];
      if (textarea && range) {
        const prefix = textarea.value.slice(0, range.start);
        const lineIndex = prefix.split("\n").length - 1;
        const totalLines = Math.max(1, textarea.value.split("\n").length);
        const ratio = lineIndex / totalLines;
        const targetScroll = Math.max(
          0,
          ratio * textarea.scrollHeight - textarea.clientHeight * 0.4,
        );
        textarea.scrollTop = targetScroll;
        textarea.setSelectionRange(range.start, range.end);
        if (fromNavigation && this.inputEl.ownerDocument.activeElement !== this.inputEl) {
          textarea.focus();
        }
      }
    }
    this.updateCountLabel();
  }

  private updateCountLabel(): void {
    const mode = this.host.getMode();
    const navigableLen =
      mode === "preview" ? this.previewMarks.length : this.sourceRanges.length;
    if (this.totalCount === 0 || navigableLen === 0 || this.activeIndex < 0) {
      this.countEl.setText("0 / 0");
      return;
    }
    const suffix = this.totalCount > navigableLen ? `${navigableLen}+` : `${this.totalCount}`;
    this.countEl.setText(`${this.activeIndex + 1} / ${suffix}`);
  }

  private ensurePreviewHighlightStyle(): void {
    const doc = this.host.getIframe()?.contentDocument;
    const head = doc?.head;
    if (!doc || !head || doc.getElementById(FIND_STYLE_ID)) {
      return;
    }
    const styleText = [
      "html body mark.moonxi-find-hit {",
      "  background: rgba(250, 204, 21, 0.48);",
      "  color: inherit;",
      "  padding: 0 1px;",
      "  border-radius: 2px;",
      "  box-shadow: none;",
      "}",
      'html body mark.moonxi-find-hit[data-active="true"] {',
      "  background: rgba(249, 115, 22, 0.86);",
      "  color: #ffffff;",
      "  outline: 2px solid rgba(249, 115, 22, 0.45);",
      "}",
    ].join("\n");
    const styleEl = createEl("style", {
      attr: { id: FIND_STYLE_ID },
      text: styleText,
    });
    head.appendChild(styleEl);
  }

  public clearHighlights(): void {
    const doc = this.host.getIframeDocument();
    const parentsToNormalize = new Set<Node>();

    if (doc) {
      const allMarks = Array.from(doc.querySelectorAll("mark.moonxi-find-hit"));
      for (const mark of allMarks) {
        const parent = mark.parentNode;
        if (parent) {
          parent.replaceChild(doc.createTextNode(mark.textContent ?? ""), mark);
          parentsToNormalize.add(parent);
        }
      }
      const styleEl = doc.getElementById(FIND_STYLE_ID);
      styleEl?.parentNode?.removeChild(styleEl);
    } else {
      for (const mark of this.previewMarks) {
        const ownerDoc = mark.ownerDocument;
        const parent = mark.parentNode;
        if (parent && ownerDoc) {
          parent.replaceChild(ownerDoc.createTextNode(mark.textContent ?? ""), mark);
          parentsToNormalize.add(parent);
        }
      }
    }

    for (const parent of parentsToNormalize) {
      try {
        parent.normalize();
      } catch {
        // Ignore normalize edge case
      }
    }

    this.previewMarks = [];
  }
}
