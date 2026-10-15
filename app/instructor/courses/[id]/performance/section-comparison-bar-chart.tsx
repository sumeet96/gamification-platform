'use client'
import type { SectionPerformance,SectionComparisonMetrics } from '@/lib/instructor/student-performance-stats'
export interface SectionComparisonBarChartProps {sections:SectionPerformance[];comparison?:SectionComparisonMetrics;className?:string}
export default function SectionComparisonBarChart({sections,className=''}:SectionComparisonBarChartProps) {
  const maxAnswers = Math.max(1,...sections.map(section=>section.questionsAnswered))
  const a=sections[0],b=sections[1]
  const comparable=a && b && a.accuracyPct!==null && b.accuracyPct!==null
  const delta=comparable ? (a.accuracyRate ?? a.accuracyPct!) - (b.accuracyRate ?? b.accuracyPct!) : null
  return <div className={`space-y-5 ${className}`}>
    <p className="text-xs text-slate-400">Sections are descriptive groups. Badges show current configuration; recorded exposure below comes from eligible answer events.</p>
    {sections.map(section=>{
      const participantCount=section.humanActiveCount ?? section.activeCount
      const participation=section.studentCount ? participantCount/section.studentCount*100 : 0
      return <section key={section.section} aria-label={`${section.section} recorded evidence`} className="space-y-3 border-b border-slate-800 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold text-white">{section.section}</h3><span className="text-xs text-slate-400">Current: {section.currentTimerArm}</span></div>
        {[
          {label:'Response accuracy',value:section.accuracyPct===null ? null : section.accuracyRate ?? section.accuracyPct,text:section.accuracyPct===null ? 'No eligible responses' : `${section.accuracyPct}% · ${section.scopedCorrectAnswers ?? '—'}/${section.questionsAnswered}`,max:100},
          {label:'Recorded participants',value:participation,text:`${participantCount}/${section.studentCount} rostered`,max:100},
          {label:'Evaluated responses',value:section.questionsAnswered,text:String(section.questionsAnswered),max:maxAnswers},
        ].map(metric=><div key={metric.label} className="space-y-1"><div className="flex justify-between gap-3 text-xs"><span className="text-slate-300">{metric.label}</span><span className="tabular-nums text-white">{metric.text}</span></div>
          <div className="h-3 rounded bg-slate-800" aria-hidden="true"><div className="h-full rounded bg-sky-500" style={{width:metric.value===null ? '0%' : `${metric.value/metric.max*100}%`}} /></div></div>)}
        {section.recordedExposure && <p className="text-xs text-slate-400">Recorded timer exposure in scored answers: {section.recordedExposure.timed} timed · {section.recordedExposure.untimed} untimed · {section.recordedExposure.unknown} unknown.</p>}
      </section>
    })}
    <p className="text-xs text-slate-400">{delta===null ? 'No comparable section accuracy estimates.' : `${a.section} minus ${b.section}: ${delta.toFixed(1)} percentage points. This is a descriptive difference, not a timer effect.`}</p>
  </div>
}
