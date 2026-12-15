import { useRef, useState, type ReactNode } from 'react';
import { Popover } from '@peridotvault/pid-ui';
import { Info } from '../icons';
import { IconButton } from './IconButton';

export function InfoPopover({ label, children }: { label: string; children: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <span ref={anchor} className="inline-flex shrink-0">
        <IconButton label={label} expanded={open} variant="ghost" icon={<Info size={16} aria-hidden />} onPress={() => setOpen((v) => !v)} />
      </span>
      <Popover open={open} onClose={() => { setOpen(false); anchor.current?.querySelector('button')?.focus(); }} anchor={anchor} label={label} role="region" className="max-w-[calc(100vw-1rem)] gap-3 p-4 text-xs leading-5 text-muted-foreground">
        <span className="text-sm font-semibold text-foreground">{label}</span>
        {children}
      </Popover>
    </>
  );
}
