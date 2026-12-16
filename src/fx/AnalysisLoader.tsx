// Presentation only: reads analysis state, never changes it.
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Check, Power, Radar, Scale, Send } from 'lucide-react';
import type { IntelligenceStage, IntelligenceStageUpdate } from '../types/trading';

const STEPS: { id: IntelligenceStage; label: string; hint: string; Icon: typeof Power }[] = [
  { id: 'wake', label: 'Wake', hint: 'Reading cTrader candles and journal memory', Icon: Power },
  { id: 'scan', label: 'Scan', hint: 'Scanning multi-timeframe ICT and BBMA structure', Icon: Radar },
  { id: 'debate', label: 'Debate', hint: 'Bull and bear desks are challenging the setup', Icon: Scale },
  { id: 'published', label: 'Publish', hint: 'Preparing the final verdict', Icon: Send },
];

// Decorative candles (not market data): [x, wickTop, wickBottom, bodyTop, bodyHeight, isUp]
const CANDLES: [number, number, number, number, number, boolean][] = [
  [8, 52, 92, 60, 22, false], [24, 58, 96, 68, 18, true], [40, 42, 82, 50, 24, true],
  [56, 46, 76, 52, 14, false], [72, 30, 72, 38, 26, true], [88, 24, 58, 30, 18, true],
  [104, 28, 64, 36, 20, false], [120, 12, 54, 20, 26, true],
];

interface Props {
  analyzing: boolean;
  activeStage: IntelligenceStage | null;
  stages: Record<IntelligenceStage, IntelligenceStageUpdate | null>;
  symbol: string;
  style: string;
}

const LoaderBody: React.FC<Omit<Props, 'analyzing'> & { onHide: () => void }> = ({
  activeStage, stages, symbol, style, onHide,
}) => {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 500);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onHide();
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [onHide]);

  const index = Math.max(0, STEPS.findIndex((s) => s.id === activeStage));
  const message = stages[STEPS[index].id]?.summary || STEPS[index].hint;

  return (
    <motion.div
      className="fx-loader"
      role="dialog"
      aria-modal="true"
      aria-label="Analysis in progress"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.3 }}
    >
      <motion.div
        className="fx-loader-card"
        initial={{ scale: 0.92, y: 18 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 1.04, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 240, damping: 22 }}
      >
        <div className="fx-orb" aria-hidden="true">
          <i className="fx-ring fx-ring-a" />
          <i className="fx-ring fx-ring-b" />
          <i className="fx-ring fx-ring-c" />
          <i className="fx-sweep" />
          <svg viewBox="0 0 134 108" className="fx-candles">
            {CANDLES.map(([x, top, bottom, y, h, up], i) => (
              <g key={x} className={up ? 'is-up' : 'is-down'} style={{ animationDelay: `${i * 0.14}s` }}>
                <line x1={x + 4} x2={x + 4} y1={top} y2={bottom} />
                <rect x={x} y={y} width="8" height={h} rx="1.5" />
              </g>
            ))}
            <path className="fx-trace" pathLength="1" d="M12 74 L28 76 L44 60 L60 58 L76 48 L92 38 L108 48 L124 28" />
          </svg>
        </div>

        <h2 className="fx-title">Analyzing {symbol}</h2>
        <p className="fx-meta">{style} · {seconds}s</p>
        <p className="fx-message" key={message} aria-live="polite">{message}</p>

        <ol className="fx-steps">
          {STEPS.map(({ id, label, Icon }, i) => {
            const done = stages[id]?.status === 'done';
            const state = done ? 'is-done' : i === index ? 'is-active' : '';
            return (
              <li key={id} className={state}>
                <span>{done ? <Check size={15} /> : <Icon size={15} />}</span>
                {label}
              </li>
            );
          })}
        </ol>

        <div className="fx-bar" aria-hidden="true">
          <i style={{ width: `${((index + 0.6) / STEPS.length) * 100}%` }} />
        </div>

        <button type="button" className="fx-hide" onClick={onHide}>
          Hide and keep running
        </button>
      </motion.div>
    </motion.div>
  );
};

export const AnalysisLoader: React.FC<Props> = ({ analyzing, ...rest }) => {
  const [hidden, setHidden] = useState(false);
  const reduced = useReducedMotion();
  const hide = React.useCallback(() => setHidden(true), []);
  useEffect(() => {
    if (!analyzing) setHidden(false);
  }, [analyzing]);

  return createPortal(
    <AnimatePresence initial={!reduced}>
      {analyzing && !hidden && <LoaderBody key="loader" {...rest} onHide={hide} />}
    </AnimatePresence>,
    document.body
  );
};
