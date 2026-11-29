'use client';

import { useEffect, useRef, useState } from 'react';
import { Calculator } from 'lucide-react';

type CalculatorOperator = '+' | '−' | '×' | '÷';

const BUTTON_ROWS = [
  ['AC', '+/-', '%', '÷'],
  ['7', '8', '9', '×'],
  ['4', '5', '6', '−'],
  ['1', '2', '3', '+'],
  ['0', '.', '⌫', '='],
];

function calculate(left: number, right: number, operator: CalculatorOperator): number {
  if (operator === '+') return left + right;
  if (operator === '−') return left - right;
  if (operator === '×') return left * right;
  if (right === 0) throw new Error('Cannot divide by zero');
  return left / right;
}

export default function DecoyCalculatorOverlay() {
  const [open, setOpen] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [display, setDisplay] = useState('0');
  const [storedValue, setStoredValue] = useState<number | null>(null);
  const [operator, setOperator] = useState<CalculatorOperator | null>(null);
  const [waitingForOperand, setWaitingForOperand] = useState(false);
  const acTapCountRef = useRef(0);
  const lastAcTapAtRef = useRef(0);
  const hintShownRef = useRef(false);
  const enterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const resetCalculator = () => {
    setDisplay('0');
    setStoredValue(null);
    setOperator(null);
    setWaitingForOperand(false);
    acTapCountRef.current = 0;
  };

  const enterDecoy = () => {
    resetCalculator();
    if (hintShownRef.current) {
      setOpen(true);
      return;
    }
    hintShownRef.current = true;
    setShowHint(true);
    enterTimerRef.current = setTimeout(() => {
      setShowHint(false);
      setOpen(true);
    }, 1700);
  };

  useEffect(
    () => () => {
      if (enterTimerRef.current) clearTimeout(enterTimerRef.current);
    },
    []
  );

  const handleAc = (now: number) => {
    acTapCountRef.current =
      now - lastAcTapAtRef.current <= 1400 ? acTapCountRef.current + 1 : 1;
    lastAcTapAtRef.current = now;
    if (acTapCountRef.current >= 3) {
      setOpen(false);
      resetCalculator();
      return;
    }
    setDisplay('0');
    setStoredValue(null);
    setOperator(null);
    setWaitingForOperand(false);
  };

  const enterDigit = (digit: string) => {
    if (display === 'Error' || waitingForOperand) {
      setDisplay(digit === '.' ? '0.' : digit);
      setWaitingForOperand(false);
      return;
    }
    if (digit === '.' && display.includes('.')) return;
    setDisplay((current) => (current === '0' && digit !== '.' ? digit : current + digit));
  };

  const chooseOperator = (nextOperator: CalculatorOperator) => {
    const currentValue = Number(display);
    if (operator && storedValue !== null && !waitingForOperand) {
      try {
        const result = calculate(storedValue, currentValue, operator);
        setDisplay(String(Number(result.toPrecision(10))));
        setStoredValue(result);
      } catch {
        setDisplay('Error');
        setStoredValue(null);
        setOperator(null);
        setWaitingForOperand(true);
        return;
      }
    } else {
      setStoredValue(currentValue);
    }
    setOperator(nextOperator);
    setWaitingForOperand(true);
  };

  const handleEquals = () => {
    if (operator === null || storedValue === null) return;
    try {
      const result = calculate(storedValue, Number(display), operator);
      setDisplay(String(Number(result.toPrecision(10))));
      setStoredValue(null);
      setOperator(null);
      setWaitingForOperand(true);
    } catch {
      setDisplay('Error');
      setStoredValue(null);
      setOperator(null);
      setWaitingForOperand(true);
    }
  };

  const handleButton = (key: string, eventTimeStamp: number) => {
    if (key === 'AC') {
      handleAc(eventTimeStamp);
      return;
    }
    if (key === '+/-') {
      if (display !== '0' && display !== 'Error') {
        setDisplay(String(Number(display) * -1));
      }
      return;
    }
    if (key === '%') {
      if (display !== 'Error') setDisplay(String(Number(display) / 100));
      return;
    }
    if (key === '⌫') {
      if (!waitingForOperand) {
        setDisplay((current) => (current.length <= 1 ? '0' : current.slice(0, -1)));
      }
      return;
    }
    if (key === '=') {
      handleEquals();
      return;
    }
    if (['+', '−', '×', '÷'].includes(key)) {
      chooseOperator(key as CalculatorOperator);
      return;
    }
    enterDigit(key);
  };

  return (
    <>
      <button
        type="button"
        onClick={enterDecoy}
        className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-xs font-bold text-slate-200 transition hover:border-emerald-500/40 hover:text-white"
      >
        <Calculator className="h-4 w-4 text-emerald-300" />
        Stealth / Decoy Screen
      </button>

      {showHint && (
        <div
          role="status"
          className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-slate-600 bg-slate-900/95 px-3 py-2 text-xs text-slate-300 shadow-xl"
        >
          Calculator opening… tap AC three times quickly to return.
        </div>
      )}

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#171717] px-4 py-8 text-white">
          <div className="w-full max-w-sm">
            <div className="flex items-center gap-2 px-2 text-sm text-neutral-300">
              <Calculator className="h-4 w-4" />
              Calculator
            </div>
            <div
              aria-live="polite"
              aria-label={`Calculator display: ${display}`}
              className="flex h-32 items-end justify-end overflow-hidden px-3 pb-3 font-light tracking-tight text-white"
              style={{ fontSize: display.length > 10 ? '2.5rem' : '4rem' }}
            >
              {display}
            </div>
            <div className="grid grid-cols-4 gap-3">
              {BUTTON_ROWS.flatMap((row) =>
                row.map((key) => {
                  const isOperator = ['÷', '×', '−', '+', '='].includes(key);
                  const isUtility = ['AC', '+/-', '%', '⌫'].includes(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-label={key === '⌫' ? 'Backspace' : key}
                      onClick={(event) => handleButton(key, event.timeStamp)}
                      className={`h-16 rounded-full text-xl font-medium transition active:scale-95 ${
                        isOperator
                          ? 'bg-orange-500 text-white hover:bg-orange-400'
                          : isUtility
                            ? 'bg-neutral-500 text-white hover:bg-neutral-400'
                            : 'bg-neutral-800 text-white hover:bg-neutral-700'
                      } ${key === '0' ? 'col-span-2 rounded-[2rem] text-left pl-7' : ''}`}
                    >
                      {key}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
