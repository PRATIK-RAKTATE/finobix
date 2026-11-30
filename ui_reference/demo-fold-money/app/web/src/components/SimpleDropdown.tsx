'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface DropdownOption {
  value: string;
  label: string;
  subLabel?: string;
}

interface SimpleDropdownProps {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  buttonClassName?: string;
  menuWidthClass?: string;
  align?: 'left' | 'right';
  prefixIcon?: React.ReactNode;
  ariaLabel?: string;
}

export function SimpleDropdown({
  value,
  options,
  onChange,
  buttonClassName = '',
  menuWidthClass = 'w-[168px]',
  align = 'right',
  prefixIcon,
  ariaLabel,
}: SimpleDropdownProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const current = options.find((o) => o.value === value) ?? options[0];

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`h-[34px] px-[12px] rounded-[8px] border text-[14px] leading-[20px] font-medium flex items-center justify-between gap-[8px] transition ${
          open
            ? 'bg-[#20294C] text-white border-[#20294C]'
            : 'bg-white text-[#20294C] border-[#C7CBDB] hover:border-[#375390]'
        } ${buttonClassName}`}
      >
        <span className="flex items-center gap-[6px] truncate">
          {prefixIcon}
          <span className="truncate">{current?.label}</span>
        </span>
        <ChevronDown className="w-[14px] h-[14px] shrink-0" />
      </button>

      {open && (
        <div
          role="listbox"
          className={`absolute top-full mt-[6px] ${menuWidthClass} rounded-[8px] border border-[#C7CBDB] bg-white shadow-popover z-40 overflow-hidden ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {options.map((opt) => {
            const selected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`w-full px-[14px] py-[11px] text-left border-b last:border-b-0 border-[#DDDFE9] flex items-center justify-between gap-[8px] transition ${
                  selected
                    ? 'bg-[#E6E7EE]/70 text-[#20294C]'
                    : 'bg-white text-[#20294C] hover:bg-[#F0F1F5]'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold uppercase tracking-[0.56px] truncate">
                    {opt.label}
                  </div>
                  {opt.subLabel && (
                    <div className="text-[14px] text-[#979DB5] truncate">{opt.subLabel}</div>
                  )}
                </div>
                {selected && (
                  <span className="w-[16px] h-[16px] rounded-[9999px] bg-[#979DB5] text-white flex items-center justify-center shrink-0">
                    <Check className="w-[10px] h-[10px]" strokeWidth={3} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
