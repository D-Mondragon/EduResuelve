import { ChartColumnBig, Clock3, Database, FileDown, Gauge, MessageSquareHeart, RefreshCw } from 'lucide-react'
import { useCallback, useState } from 'react'
import { useCurrentUser } from '../auth/authContext'
import {
  DataQualitySection,
  KpiCard,
  PerformanceSection,
  ResolutionSection,
  SatisfactionSection,
} from '../components/quality/QualitySections'
import { Button } from '../components/ui/Button'
import { ErrorState, LoadingState, PageHeader } from '../components/ui/Feedback'
import { useToast } from '../components/toast/toastContext'
import { useAsync } from '../hooks/useAsync'
import { api } from '../lib/api'
import { formatDateTime } from '../lib/format'
import { formatPct, QUALITY_TARGETS, targetState } from '../lib/quality'

/* --------------------------------- Página -------------------------------- */

function QualityPage() {
  const user = useCurrentUser()
  const [days, setDays] = useState(30)
  const loadQuality = useCallback(() => api.qualityStats(), [])
  const loadPerf = useCallback(() => api.perfStats(days), [days])
  const quality = useAsync(loadQuality)
  const perf = useAsync(loadPerf)
  const { notify } = useToast()
  const refreshing = quality.refreshing || perf.refreshing

  // Recalcula ambos bloques sin ocultar lo que se ve y avisa el resultado
  const refresh = async () => {
    const [qualityError, perfError] = await Promise.all([quality.reload(true), perf.reload(true)])
    const error = qualityError ?? perfError
    if (error) notify(`No se pudieron actualizar los indicadores: ${error.message}`, 'error')
    else notify('Indicadores actualizados.')
  }

  const q = quality.data
  const p = perf.data
  const resolutionPct = q?.resolution.withinTargetPct ?? null
  const csat = q?.satisfaction.csatPct ?? null
  const under = p && p.overall.count > 0 ? p.overall.underThresholdPct : null
  const dq = q?.dataQuality.score ?? null

  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          <>
            <Button disabled={quality.loading} icon={RefreshCw} loading={refreshing} onClick={() => void refresh()} variant="secondary">
              {refreshing ? 'Actualizando…' : 'Actualizar'}
            </Button>
            <Button disabled={!q} icon={FileDown} onClick={() => window.print()} title="Abre el diálogo de impresión: elige “Guardar como PDF”" variant="secondary">
              Exportar PDF
            </Button>
          </>
        }
        description="Indicadores del servicio en todos los colegios frente a sus metas. Solo cifras: sin códigos de incidencia ni datos de estudiantes."
        icon={ChartColumnBig}
        title="Calidad del servicio"
      />

      {q && (
        <p className="text-sm text-muted">
          Calculado el {formatDateTime(q.generatedAt)} sobre {q.totals.incidents} incidencias de todos los colegios ({q.totals.open} abiertas,{' '}
          {q.totals.resolved} resueltas, {q.totals.closed} cerradas, {q.totals.discarded} descartadas)
          <span className="hidden print:inline"> · Reporte generado por {user.fullName}</span>.
        </p>
      )}

      {quality.loading && !q ? (
        <LoadingState label="Calculando indicadores…" />
      ) : quality.error && !q ? (
        <ErrorState error={quality.error} onRetry={() => quality.reload()} />
      ) : q ? (
        <>
          <section aria-label="Indicadores principales" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard
              detail="Incidencias resueltas dentro de la meta de su prioridad"
              icon={Clock3}
              label="Oportunidad"
              state={targetState(resolutionPct, QUALITY_TARGETS.resolutionWithinTargetPct)}
              target={`≥ ${QUALITY_TARGETS.resolutionWithinTargetPct} %`}
              value={formatPct(resolutionPct)}
            />
            <KpiCard
              detail={`Encuestas con 4 o 5 estrellas (${q.satisfaction.responses} respuestas)`}
              icon={MessageSquareHeart}
              label="Satisfacción (CSAT)"
              state={targetState(csat, QUALITY_TARGETS.csatPct)}
              target={`≥ ${QUALITY_TARGETS.csatPct} %`}
              value={formatPct(csat)}
            />
            <KpiCard
              detail={p ? `Operaciones en menos de 3 s, últimos ${p.days} días` : 'Cargando mediciones…'}
              icon={Gauge}
              label="Rendimiento"
              state={targetState(under, QUALITY_TARGETS.underThresholdPct)}
              target={`≥ ${QUALITY_TARGETS.underThresholdPct} % en menos de 3 s`}
              value={formatPct(under)}
            />
            <KpiCard
              detail="Promedio de los controles de integridad, consistencia, unicidad y actualización"
              icon={Database}
              label="Calidad de datos"
              state={targetState(dq, QUALITY_TARGETS.dataQualityScore)}
              target={`≥ ${QUALITY_TARGETS.dataQualityScore} %`}
              value={formatPct(dq)}
            />
          </section>

          <ResolutionSection data={q.resolution} />
          <SatisfactionSection data={q.satisfaction} />
          {perf.error && !p ? (
            <ErrorState error={perf.error} onRetry={() => perf.reload()} />
          ) : (
            <PerformanceSection data={p} days={days} onDays={setDays} />
          )}
          <DataQualitySection data={q.dataQuality} />

          <p className="text-xs leading-5 text-muted">
            Metas de resolución por prioridad: Crítica ≤ 24 h, Alta ≤ 3 días, Media ≤ 7 días, Baja ≤ 15 días. Los
            indicadores se calculan en el momento con los datos registrados; las mediciones de rendimiento se conservan 90
            días.
          </p>
        </>
      ) : null}
    </div>
  )
}

export default QualityPage
