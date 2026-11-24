import { Loader2 } from 'lucide-react';

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-gray-400 gap-2">
      <Loader2 className="h-6 w-6 animate-spin text-[#00A83E]" />
      {label && <span className="text-xs text-gray-500">{label}</span>}
    </div>
  );
}