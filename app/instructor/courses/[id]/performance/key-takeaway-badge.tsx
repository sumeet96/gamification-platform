import React from 'react'
import { Sparkles, AlertTriangle, TrendingUp, Info, Users, Clock } from 'lucide-react'

export interface KeyTakeawayBadgeProps {
  message: string
  title?: string
  variant?: 'emerald' | 'amber' | 'sky' | 'purple' | 'slate'
  icon?: 'sparkles' | 'alert' | 'trending' | 'info' | 'users' | 'clock' | React.ReactNode
  className?: string
}

export default function KeyTakeawayBadge({
  message,
  title,
  variant = 'emerald',
  icon = 'sparkles',
  className = '',
}: KeyTakeawayBadgeProps) {
  const variantStyles = {
    emerald: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200',
    amber: 'bg-amber-500/10 border-amber-500/25 text-amber-200',
    sky: 'bg-sky-500/10 border-sky-500/25 text-sky-200',
    purple: 'bg-purple-500/10 border-purple-500/25 text-purple-200',
    slate: 'bg-slate-800/80 border-slate-700/80 text-slate-300',
  }

  const iconColor = {
    emerald: 'text-emerald-400',
    amber: 'text-amber-400',
    sky: 'text-sky-400',
    purple: 'text-purple-400',
    slate: 'text-slate-400',
  }

  const renderIcon = () => {
    if (React.isValidElement(icon)) return icon

    const iconClass = `w-3.5 h-3.5 shrink-0 ${iconColor[variant]}`
    switch (icon) {
      case 'alert':
        return <AlertTriangle className={iconClass} />
      case 'trending':
        return <TrendingUp className={iconClass} />
      case 'info':
        return <Info className={iconClass} />
      case 'users':
        return <Users className={iconClass} />
      case 'clock':
        return <Clock className={iconClass} />
      case 'sparkles':
      default:
        return <Sparkles className={iconClass} />
    }
  }

  return (
    <div
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs font-medium leading-snug transition-colors ${variantStyles[variant]} ${className}`}
    >
      <div className="mt-0.5">{renderIcon()}</div>
      <div className="flex-1">
        {title && <span className="font-bold uppercase tracking-wider text-[10px] mr-1.5 opacity-90">{title}:</span>}
        <span>{message}</span>
      </div>
    </div>
  )
}
