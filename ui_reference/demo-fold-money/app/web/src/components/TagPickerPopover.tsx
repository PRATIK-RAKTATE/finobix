'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { TAG_GROUPS } from '@/lib/api/mockData';
import { SubCategoryGlyph } from './Icons';

interface TagPickerPopoverProps {
  currentTag: string | null;
  onSelect: (tag: string | null) => void;
  onClose: () => void;
  align?: 'left' | 'right';
}

export function TagPickerPopover({
  currentTag,
  onSelect,
  onClose,
  align = 'right',
}: TagPickerPopoverProps) {
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<string | null>(currentTag);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onClickOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClickOutside);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClickOutside);
    };
  }, [onClose]);

  const normalized = query.trim().toLowerCase();
  const filteredGroups = TAG_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter(
      (item) =>
        !normalized ||
        item.label.toLowerCase().includes(normalized) ||
        g.name.toLowerCase().includes(normalized)
    ),
  })).filter((g) => g.items.length > 0);

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Select tag"
      className={`absolute top-full mt-2 z-50 w-[332px] rounded-[12px] border border-[#C7CBDB] bg-white p-[12px] shadow-popover ${
        align === 'right' ? 'right-0' : 'left-0'
      }`}
    >
      <div className="relative mb-[10px]">
        <Search className="w-[16px] h-[16px] text-[#979DB5] absolute left-[12px] top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search tags"
          autoFocus
          className="w-full h-[38px] rounded-[8px] border-[1.5px] border-[#375390] bg-white pl-[36px] pr-[12px] text-[15px] text-[#20294C] placeholder:text-[#979DB5]"
        />
      </div>

      <div className="max-h-[260px] overflow-y-auto space-y-[10px] pr-[2px]">
        {filteredGroups.map((group) => (
          <div
            key={group.name}
            className="rounded-[10px] bg-[#F0F1F5] p-[12px]"
          >
            <div className="flex items-start gap-[8px] mb-[10px]">
              <span className="w-[10px] h-[10px] rounded-full bg-[#C7CBDB] mt-[5px] shrink-0" />
              <div>
                <div className="text-[14px] font-semibold leading-[18px] text-[#20294C]">
                  {group.name}
                </div>
                <div className="text-[12px] leading-[16px] text-[#676B89]">
                  {group.description}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-[8px]">
              {group.items.map((item) => {
                const isSelected =
                  draft?.toUpperCase() === item.label.toUpperCase() ||
                  draft?.toUpperCase() === group.name.toUpperCase();
                return (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() =>
                      setDraft(item.label === 'No icon' ? null : item.label.toUpperCase())
                    }
                    className={`flex items-center gap-[5px] rounded-[6px] px-[6px] py-[5px] text-left text-[12px] leading-[15px] transition ${
                      isSelected
                        ? 'bg-white text-[#20294C] font-semibold ring-1 ring-[#375390]'
                        : 'text-[#676B89] hover:bg-white/70 hover:text-[#20294C]'
                    }`}
                  >
                    <SubCategoryGlyph icon={item.iconKey} />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-[10px] grid grid-cols-2 gap-[8px] pt-[6px] border-t border-[#DDDFE9]">
        <button
          type="button"
          onClick={onClose}
          className="h-[36px] rounded-[8px] border border-[#DDDFE9] bg-[#F0F1F5] text-[14px] font-semibold text-[#C72E35] hover:bg-[#DDDFE9]/60 transition"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => {
            onSelect(draft);
            onClose();
          }}
          className="h-[36px] rounded-[8px] border border-[#C7CBDB] bg-white text-[14px] font-semibold text-[#20294C] hover:border-[#375390] transition"
        >
          Done
        </button>
      </div>
    </div>
  );
}
