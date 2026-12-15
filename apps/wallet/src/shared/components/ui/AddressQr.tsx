import qrcode from "qrcode-generator";

// The one QR boilerplate: bare rounded white modules on the surface (no plate),
// with a dark quiet zone and the PeridotID mark centred on a white badge —
// every address QR looks the same regardless of chain. Level "H" tolerates the
// mark covering the middle.
export function AddressQr({ value, size = 200 }: { value: string; size?: number }) {
  const qr = qrcode(0, "H");
  qr.addData(value);
  qr.make();
  const count = qr.getModuleCount();
  return (
    <div className="relative self-center p-3">
      <svg width={size} height={size} viewBox={`0 0 ${count} ${count}`} className="block fill-current text-accent">
        {Array.from({ length: count }, (_, row) =>
          Array.from({ length: count }, (_, col) =>
            qr.isDark(row, col) ? <rect key={`${row}-${col}`} x={col} y={row} width={1} height={1} rx={0.35} /> : null,
          ),
        )}
      </svg>
      <span className="absolute top-1/2 left-1/2 flex size-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-lg bg-gradient-to-br from-[#349b65] to-accent p-3 ring-4 ring-background">
        <img src="/logo/logo.png" alt="PeridotID" width={32} height={32} className="size-full object-contain brightness-0 invert" />
      </span>
    </div>
  );
}
