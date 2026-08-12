'use client'

import GlassPanel from '@/components/GlassPanel'

export default function ReviewItem({ 
  item, 
  isSelected, 
  onToggle,
  disabled
}: { 
  item: any, 
  isSelected: boolean, 
  onToggle: () => void,
  disabled?: boolean
}) {
  return (
    <GlassPanel className={`p-5 transition-all duration-300 border-2
      ${disabled ? 'opacity-50 pointer-events-none cursor-not-allowed' : 'cursor-pointer'}
      ${isSelected ? 'border-emerald-500/50 bg-emerald-950/20' : 'border-transparent hover:border-slate-700'}
    `}
    onClick={disabled ? undefined : onToggle}
    >
      <div className="flex gap-4">
        <div className="flex items-start pt-1">
          <div className={`w-5 h-5 rounded border flex items-center justify-center transition-colors
            ${isSelected ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-slate-600 bg-slate-900'}
          `}>
            {isSelected && (
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5">
                <polyline points="20 6 9 17 4 12"></polyline>
              </svg>
            )}
          </div>
        </div>

        <div className="flex-grow">
          <div className="mb-2 flex items-center gap-3">
            <span className="inline-block px-2 py-0.5 rounded text-xs font-mono bg-slate-800 text-slate-400">
              {item.kind === 'mcq' ? 'Multiple Choice' : 'Term/Definition'}
            </span>
          </div>

          <div>
            {item.kind === 'mcq' ? (
              <div>
                <p className="font-medium text-white mb-3 text-lg leading-snug">{item.stem}</p>
                <ul className="space-y-2">
                  {item.options?.map((opt: string, i: number) => (
                    <li key={i} className={`text-sm px-3 py-2 rounded-lg ${i === item.answer ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' : 'bg-slate-800/50 text-slate-400'}`}>
                      {opt}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div>
                <p className="font-bold text-white text-lg mb-1">{item.term}</p>
                <p className="text-slate-300 text-sm italic mb-2">"{item.clue}"</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </GlassPanel>
  )
}
