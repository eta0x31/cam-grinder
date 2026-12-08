"use client";

import { useEffect, useState } from "react";

interface TextKeyboardProps {
  title: string;
  /** Hint line under the title (e.g. requirements). */
  hint?: string;
  initialValue?: string;
  /** Mask the input (passwords); a toggle reveals it. */
  secret?: boolean;
  confirmLabel?: string;
  /** When set, OK is disabled until this returns true. */
  isValid?: (value: string) => boolean;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}

const LETTERS = [
  ["q", "w", "e", "r", "t", "z", "u", "i", "o", "p"],
  ["a", "s", "d", "f", "g", "h", "j", "k", "l"],
  ["y", "x", "c", "v", "b", "n", "m"],
];
const SYMBOLS = [
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
  ["@", "#", "$", "%", "&", "*", "-", "_", "+", "="],
  ["!", "?", ".", ",", ":", ";", "/", "\\", "'", '"'],
  ["(", ")", "[", "]", "{", "}", "<", ">", "~", "|"],
];

/**
 * Full-screen text keyboard overlay for the kiosk (there is no OS keyboard).
 * QWERTZ letters with shift, a symbols page, and a show/hide toggle for
 * secrets. Like the Numpad it is sized in fixed px, independent of the
 * enlarged root font.
 */
export function TextKeyboard({
  title,
  hint,
  initialValue = "",
  secret = false,
  confirmLabel = "OK",
  isValid,
  onConfirm,
  onCancel,
}: TextKeyboardProps) {
  const [text, setText] = useState(initialValue);
  const [shift, setShift] = useState(false);
  const [symbols, setSymbols] = useState(false);
  const [reveal, setReveal] = useState(!secret);
  const ok = isValid ? isValid(text) : true;

  // Physical keyboard support (handy in development).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
      else if (e.key === "Enter") {
        if (ok) onConfirm(text);
      }
      else if (e.key === "Backspace") setText((t) => t.slice(0, -1));
      else if (e.key.length === 1) setText((t) => t + e.key);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [text, ok, onCancel, onConfirm]);

  const type = (k: string) => {
    setText((t) => t + (shift ? k.toUpperCase() : k));
    if (shift) setShift(false);
  };

  const rows = symbols ? SYMBOLS : LETTERS;
  const shown = reveal ? text : "•".repeat(text.length);

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 p-[3vh]">
      <div className="flex h-full w-[min(96vw,1500px)] flex-col gap-3 rounded-2xl border border-border bg-surface p-5 shadow-2xl">
        <div className="flex items-baseline gap-4">
          <div className="text-[22px] font-semibold">{title}</div>
          {hint && <div className="text-[16px] text-muted">{hint}</div>}
        </div>

        <div className="flex items-center gap-3 rounded-xl bg-bg px-4 py-3">
          <div className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[34px] leading-tight">
            {shown}
            <span className="ml-0.5 inline-block w-[3px] animate-pulse bg-accent align-middle">
              &nbsp;
            </span>
          </div>
          {secret && (
            <button
              type="button"
              onClick={() => setReveal((r) => !r)}
              className="h-[56px] shrink-0 rounded-lg border border-border px-4 text-[18px] active:bg-surface-2"
            >
              {reveal ? "Hide" : "Show"}
            </button>
          )}
        </div>

        <div className="flex flex-1 flex-col gap-2">
          {rows.map((row, i) => (
            <div key={i} className="flex flex-1 justify-center gap-2">
              {!symbols && i === 2 && (
                <Key
                  wide
                  active={shift}
                  onClick={() => setShift((s) => !s)}
                >
                  ⇧
                </Key>
              )}
              {row.map((k) => (
                <Key key={k} onClick={() => type(k)}>
                  {shift && !symbols ? k.toUpperCase() : k}
                </Key>
              ))}
              {!symbols && i === 2 && (
                <Key wide onClick={() => setText((t) => t.slice(0, -1))}>
                  ⌫
                </Key>
              )}
            </div>
          ))}
          <div className="flex flex-1 justify-center gap-2">
            <Key wide onClick={() => setSymbols((s) => !s)}>
              {symbols ? "ABC" : "123 #+="}
            </Key>
            <Key grow onClick={() => setText((t) => t + " ")}>
              space
            </Key>
            {symbols && (
              <Key wide onClick={() => setText((t) => t.slice(0, -1))}>
                ⌫
              </Key>
            )}
            <Key wide onClick={() => setText("")}>
              Clear
            </Key>
          </div>
        </div>

        <div className="grid h-[76px] shrink-0 grid-cols-2 gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-border text-[24px] font-semibold active:bg-surface-2"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!ok}
            onClick={() => onConfirm(text)}
            className="rounded-xl bg-accent text-[24px] font-bold text-bg active:bg-accent-strong disabled:opacity-40"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function Key({
  children,
  onClick,
  wide,
  grow,
  active,
}: {
  children: React.ReactNode;
  onClick: () => void;
  wide?: boolean;
  grow?: boolean;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        "flex items-center justify-center rounded-xl border border-border text-[28px] font-semibold transition-all duration-75 active:bg-accent active:text-bg",
        grow ? "flex-[5]" : wide ? "flex-[1.6]" : "flex-1",
        "max-w-[180px]",
        grow ? "max-w-none" : "",
        active ? "bg-accent text-bg" : "bg-surface-2 text-text",
      ].join(" ")}
    >
      {children}
    </button>
  );
}
