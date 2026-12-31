import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEventHandler, KeyboardEvent, RefObject, SyntheticEvent } from "react";
import { applyCompletion, candidates, completionContext, placeMenu, type Context } from "./complete";
import { kindOf, splitVars, type Defs, type Kind } from "./highlight";

// A text field can't style part of its own text, so each one here is a transparent field laid over a copy of its text
// in which the {{variables}} are marked. The real field keeps the caret, selection and typing; the copy only paints.

type Field = HTMLInputElement | HTMLTextAreaElement;

function Marked({ text, defs }: { text: string; defs: Defs }) {
  return (
    <>
      {splitVars(text).map((p, i) =>
        p.name === undefined ? (
          p.text
        ) : (
          <mark key={i} className={`var ${kindOf(p.name, defs)}`}>
            {p.text}
          </mark>
        ),
      )}
    </>
  );
}

/** Where the caret is on screen. The copy of the text lays out exactly like the field, so ask it. */
function caretRect(back: HTMLElement, offset: number): DOMRect | null {
  const walker = document.createTreeWalker(back, NodeFilter.SHOW_TEXT);
  let left = offset;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.nodeValue!.length;
    if (left <= length) {
      const range = document.createRange();
      range.setStart(node, left);
      range.collapse(true);
      return range.getClientRects()[0] ?? range.getBoundingClientRect();
    }
    left -= length;
  }
  return null;
}

/** Whether a point is inside everything that clips it (the field itself, the pane it scrolls in, the window). */
function inView(from: Element | null, y: number): boolean {
  for (let el = from; el && el !== document.documentElement; el = el.parentElement) {
    if (getComputedStyle(el).overflowY === "visible") continue;
    const r = el.getBoundingClientRect();
    if (y < r.top || y > r.bottom) return false;
  }
  return y >= 0 && y <= window.innerHeight;
}

const KIND_LABEL: Record<Kind, string> = { env: "environment", dynamic: "dynamic", script: "script", unknown: "" };

/**
 * The suggestion list for `{{`: typing `{{` (or inside an existing `{{name}}`) lists the variables that can go there,
 * filtered as you type. Up/Down choose, Enter or Tab insert, Esc closes, and a click inserts too.
 */
function useCompletion(value: string, onChange: (v: string) => void, defs: Defs, el: RefObject<Field | null>, back: RefObject<HTMLDivElement | null>, wrap: RefObject<HTMLDivElement | null>) {
  const id = useId();
  const [ctx, setCtx] = useState<Context | null>(null);
  const [index, setIndex] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null); // the `{{` that Esc closed the list for
  const [pos, setPos] = useState<ReturnType<typeof placeMenu> | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const caretAfter = useRef<number | null>(null);

  const items = useMemo(() => (ctx ? candidates(ctx.query, defs) : []), [ctx?.query, defs]);
  const wanted = ctx !== null && ctx.start !== dismissed && items.length > 0;
  // Only a list that can be seen is open: keys must not pick from one that is scrolled away.
  const open = wanted && pos !== null;

  function refresh(t: Field) {
    const caret = t.selectionStart;
    const next = caret !== null && caret === t.selectionEnd ? completionContext(t.value, caret) : null;
    if (next?.query !== ctx?.query) setIndex(0);
    setCtx(next);
    setDismissed((d) => (next && next.start === d ? d : null));
  }

  // Put the list by the caret, before the browser paints. It is fixed in the window, so that a scrolling pane can't cut
  // it off, and follows when anything scrolls or the window changes size.
  useLayoutEffect(() => {
    if (!wanted) {
      setPos(null);
      return;
    }
    function place() {
      const f = el.current;
      const b = back.current;
      const w = wrap.current;
      const menu = list.current;
      if (!f || !b || !w || !menu) return;
      b.scrollLeft = f.scrollLeft; // the copy can be a frame behind the field
      b.scrollTop = f.scrollTop;
      const r = caretRect(b, f.selectionStart ?? 0);
      if (!r) return setPos(null);
      // Sideways it follows the caret. Up and down: clear of the whole field when it is one line (the caret's line would
      // cover the field's own border), or of the caret's line in a tall field.
      const single = f instanceof HTMLInputElement;
      const { top, bottom } = single ? w.getBoundingClientRect() : r;
      // a tall field scrolls its own lines, so it counts among what can clip the caret
      if (!inView(single ? w.parentElement : f, (top + bottom) / 2)) return setPos(null);
      setPos(
        placeMenu(
          { x: r.left, top, bottom },
          { width: menu.offsetWidth, height: Math.min(220, menu.scrollHeight + 2) }, // 220 and the border, as in App.css
          { width: document.documentElement.clientWidth, height: window.innerHeight },
        ),
      );
    }
    place();
    const moved = (e: Event) => e.target !== list.current && place();
    window.addEventListener("scroll", moved, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", moved, true);
      window.removeEventListener("resize", place);
    };
  }, [wanted, ctx?.start, ctx?.query, value]);

  useEffect(() => {
    if (open) document.getElementById(`${id}-${index}`)?.scrollIntoView({ block: "nearest" });
  }, [open, index, id]);

  function accept(name: string) {
    const f = el.current;
    if (!ctx || !f) return;
    const r = applyCompletion(f.value, ctx, name);
    if (r.value === f.value) f.setSelectionRange(r.caret, r.caret);
    else {
      caretAfter.current = r.caret; // set once React has put the new text in the field
      onChange(r.value);
    }
    setCtx(null);
    setDismissed(null);
  }
  useLayoutEffect(() => {
    if (caretAfter.current !== null && el.current) {
      el.current.setSelectionRange(caretAfter.current, caretAfter.current);
      caretAfter.current = null;
    }
  }, [value]);

  function onKeyDown(e: KeyboardEvent<Field>) {
    if (!open || e.nativeEvent.isComposing) return; // keys that belong to an input method are not ours
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => (i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault(); // Enter would otherwise send the request
      accept(items[index].name);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setDismissed(ctx!.start);
    }
  }

  const menu =
    wanted ? (
      // Drawn unseen first, to be measured.
      <ul className="suggest" role="listbox" id={id} ref={list} style={pos ?? { left: 0, top: 0, visibility: "hidden" }}>
        {items.map((c, i) => (
          <li
            key={c.name}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === index}
            className={`kind-${c.kind}`}
            // mousedown, not click: it must not take focus away from the field.
            onMouseDown={(e) => {
              e.preventDefault();
              accept(c.name);
            }}
            onMouseMove={() => setIndex(i)}
          >
            <span>{c.name}</span>
            <small>{KIND_LABEL[c.kind]}</small>
          </li>
        ))}
      </ul>
    ) : null;

  return {
    refresh,
    menu,
    fieldProps: {
      onKeyDown,
      onKeyUp: (e: SyntheticEvent<Field>) => refresh(e.currentTarget),
      onClick: (e: SyntheticEvent<Field>) => refresh(e.currentTarget),
      onSelect: (e: SyntheticEvent<Field>) => refresh(e.currentTarget),
      onBlur: () => setCtx(null),
      "aria-haspopup": "listbox" as const,
      "aria-expanded": open,
      "aria-controls": id,
      "aria-activedescendant": open ? `${id}-${index}` : undefined,
    },
  };
}

type Props = { value: string; onChange: (v: string) => void; defs: Defs; label: string; placeholder?: string };

/** A one-line field (the URL). */
export function VarInput({
  value, onChange, defs, label, placeholder, name, onPaste, autoFocus,
}: Props & { name?: string; onPaste?: ClipboardEventHandler<HTMLInputElement>; autoFocus?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const completion = useCompletion(value, onChange, defs, input, back, wrap);

  // An input fires no scroll event when typing pushes its text sideways, so while it has focus the copy follows it
  // every frame.
  useEffect(() => {
    const el = input.current!;
    let raf = 0;
    const sync = () => {
      if (back.current) back.current.scrollLeft = el.scrollLeft;
    };
    const loop = () => {
      sync();
      raf = requestAnimationFrame(loop);
    };
    const start = () => {
      cancelAnimationFrame(raf);
      loop();
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      sync();
    };
    el.addEventListener("focus", start);
    el.addEventListener("blur", stop);
    if (document.activeElement === el) start();
    return () => {
      el.removeEventListener("focus", start);
      el.removeEventListener("blur", stop);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div className="varbox" ref={wrap}>
      <div className="backdrop line" ref={back} aria-hidden="true">
        <span>
          <Marked text={value} defs={defs} />
        </span>
      </div>
      <input
        ref={input}
        name={name}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        spellCheck={false}
        autoFocus={autoFocus}
        onChange={(e) => {
          onChange(e.target.value);
          completion.refresh(e.target);
        }}
        onPaste={onPaste}
        {...completion.fieldProps}
      />
      {completion.menu}
    </div>
  );
}

/** A multi-line field (headers, body). */
export function VarTextarea({ value, onChange, defs, label, placeholder }: Props) {
  const area = useRef<HTMLTextAreaElement>(null);
  const back = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const completion = useCompletion(value, onChange, defs, area, back, wrap);
  return (
    <div className="varbox area" ref={wrap}>
      <div className="backdrop" ref={back} aria-hidden="true">
        <Marked text={value} defs={defs} />
        {"\n" /* keeps the copy as tall as the field when the text ends with a line break */}
      </div>
      <textarea
        ref={area}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        spellCheck={false}
        onChange={(e) => {
          onChange(e.target.value);
          completion.refresh(e.target);
        }}
        onScroll={(e) => {
          if (back.current) {
            back.current.scrollTop = e.currentTarget.scrollTop;
            back.current.scrollLeft = e.currentTarget.scrollLeft;
          }
        }}
        {...completion.fieldProps}
      />
      {completion.menu}
    </div>
  );
}
