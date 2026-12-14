// From Uiverse.io by rushiraj_9882 - https://uiverse.io/rushiraj_9882/cowardly-earwig-51
// MIT License, Copyright (c) rushiraj_9882 (Rushiraj Sonawane)
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const CANDLES: [color: string, delay: string][] = [
  ['bg-green-500', 'animate-[bounce_1s_ease-in-out_infinite_0.1s]'],
  ['bg-red-500', 'animate-[bounce_1s_ease-in-out_infinite_0.2s]'],
  ['bg-green-500', 'animate-[bounce_1s_ease-in-out_infinite_0.1s]'],
];

/** Shows the candle loader briefly each time `page` changes (not on first load). */
export const PageLoader: React.FC<{ page: string }> = ({ page }) => {
  const [visible, setVisible] = useState(false);
  const previous = useRef(page);

  useLayoutEffect(() => {
    if (previous.current === page) return;
    previous.current = page;
    setVisible(true);
  }, [page]);

  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(() => setVisible(false), 700);
    return () => window.clearTimeout(timer);
  }, [visible, page]);

  if (!visible) return null;

  return createPortal(
    <div className="fixed inset-0 z-[1050] bg-[#0b0b0f]" role="status" aria-label="Loading page">
      <div className="w-[100%] h-screen gap-1 pt-40 pb-40 relative flex items-center justify-center">
        {CANDLES.map(([color, delay], i) => (
          <div key={i} className={`flex flex-col items-center ${delay}`}>
            <div className={`w-1 h-6 ${color}`} />
            <div className={`w-3 h-12 ${color} rounded-sm`} />
            <div className={`w-1 h-6 ${color}`} />
          </div>
        ))}
      </div>
    </div>,
    document.body
  );
};
