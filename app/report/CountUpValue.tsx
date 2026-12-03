"use client";

import { useEffect, useRef, useState } from "react";
import { formatFieldValue } from "@/lib/format";

/** Animates a stat tile's number counting up from 0 on first render (or from its previous value,
 * if it changes later without a full page reload). Pure CSS/JS in the browser — this only works on
 * the live webpage, not inside an email, since every email client strips JavaScript entirely. */
export default function CountUpValue({ value, unit }: { value: number; unit?: string }) {
  const [display, setDisplay] = useState(0);
  const prevValue = useRef(0);
  const isFirstRun = useRef(true);

  useEffect(() => {
    const from = isFirstRun.current ? 0 : prevValue.current;
    isFirstRun.current = false;
    const to = value;
    prevValue.current = value;

    if (from === to) {
      setDisplay(to);
      return;
    }

    const duration = 900;
    const start = performance.now();
    let raf = 0;
    function tick(now: number) {
      const t = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(from + (to - from) * eased);
      if (t < 1) raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);

  return <>{formatFieldValue(Math.round(display), unit)}</>;
}
