/* eslint-disable @typescript-eslint/no-explicit-any */
"use client"

import { useEffect, useState, useRef, useMemo, useCallback } from "react"
import { Mail } from "lucide-react"
import { VideoTaskPreview } from "@/components/create-study/VideoTaskPreview"
import { Button } from "@/components/ui/button"
import { buildTaskGenerationPayloadFromLocalStorage, cancelTaskGeneration, downloadTaskMatrixCsv, generateTasksWithPolling, JobStatus, getTaskGenerationResult, getTaskGenerationStatus, validateDesignConstraints, subscribeTaskGenerationStatus } from "@/lib/api/StudyAPI"
import {
  isTaskGenerationSaving,
  isTaskResultNotReady,
  presentTaskGenerationStatus,
  resolveTaskGenerationUpdate,
  SAVING_TASKS_MESSAGE,
  TASK_GENERATION_CANCELLED_MESSAGE,
} from "@/lib/utils/taskGenerationProgress"
import { useJobNotifications } from "@/lib/jobs/JobNotificationContext"
import {
  areGeneratedTasksStale,
  getCurrentStudyType,
  isStudyStructureReadyForCurrentType,
} from "@/lib/utils/createStudyStorage"
import { matrixStillHasRawVideo } from "@/lib/utils/videoEncodeStatus"
import JSZip from "jszip"

function normalizeResultStudyType(raw: unknown): string | null {
  const v = String(raw || "").toLowerCase().trim()
  if (v === "grid" || v === "layer" || v === "text" || v === "hybrid" || v === "video") return v
  return null
}

const GENERATION_ERROR_KEY = 'cs_step7_generation_error'

function getTaskGenerationFailureSuggestion(errorMessage: string): string {
  const lower = String(errorMessage).toLowerCase()
  const isCapacityError = /t\s*\/?\s*e|preflight|not enough|insufficient|a_min|absence|capacity|unable to lock t|design constraint|infeasible|cannot be generated/i.test(lower)
  if (/cannot be generated/i.test(lower)) {
    return 'This study cannot be generated within 2× tasks per respondent. Remove images from the layer named below, or loosen its design constraints.'
  }
  if (isCapacityError) {
    return 'Try adding more elements or categories in Step 5, loosening design constraints, or reducing tasks per respondent.'
  }
  if (/timeout|timed out|retry|retries|max attempts/i.test(lower)) {
    return 'The server could not finish in time. Try simplifying your study structure or retry in a moment.'
  }
  return 'Please review your study structure and try again. If the problem persists, try adding more elements or adjusting task counts.'
}

function isTaskGenerationCapacityError(errorMessage: string): boolean {
  const lower = String(errorMessage).toLowerCase()
  return /t\s*\/?\s*e|preflight|not enough|insufficient|a_min|absence|capacity|unable to lock t|design constraint|infeasible|cannot be generated/i.test(lower)
}

function saveGenerationError(message: string) {
  try {
    localStorage.setItem(GENERATION_ERROR_KEY, JSON.stringify({ message, timestamp: Date.now() }))
  } catch { /* ignore */ }
}

function loadGenerationError(): string | null {
  try {
    const raw = localStorage.getItem(GENERATION_ERROR_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return typeof parsed?.message === 'string' ? parsed.message : null
  } catch {
    return null
  }
}

function clearGenerationError() {
  try {
    localStorage.removeItem(GENERATION_ERROR_KEY)
  } catch { /* ignore */ }
}

interface Step7TaskGenerationProps {
  onNext: () => void
  onBack: () => void
  active?: boolean
  onDataChange?: () => void
  isReadOnly?: boolean
  /** When Keys step exists (special creator), Task Gen is step 8; otherwise 7 */
  lastStepNumber?: number
}

export function Step7TaskGeneration({ onNext, onBack, active = false, onDataChange, isReadOnly = false, lastStepNumber = 7 }: Step7TaskGenerationProps) {
  const { registerJob, watchJob, jobs } = useJobNotifications()
  const latestTaskJobIdRef = useRef<string | null>(null)
  const appliedTaskResultJobRef = useRef<string | null>(null)
  const visibilityStatusCheckRef = useRef<boolean>(false)
  const [isGenerating, setIsGenerating] = useState(false)
  const [cancellingGeneration, setCancellingGeneration] = useState(false)
  const [generationNotice, setGenerationNotice] = useState<string | null>(null)
  const activeGenerationJobRef = useRef<string | null>(null)
  const [matrix, setMatrix] = useState<any | null>(null)
  const [isStatsOpen, setIsStatsOpen] = useState(false)
  const [isDownloadingAssets, setIsDownloadingAssets] = useState(false)
  const [countdownSeconds, setCountdownSeconds] = useState(600) // 10 minutes
  const countdownRef = useRef(600)

  // Background job polling states
  const [jobStatus, setJobStatus] = useState<JobStatus | null>(null)
  const [isPolling, setIsPolling] = useState(false)
  const [pollingError, setPollingError] = useState<string | null>(null)
  const [highestProgress, setHighestProgress] = useState<number>(0)
  const [jobStartTime, setJobStartTime] = useState<number | null>(null)
  const timerInitialized = useRef<boolean>(false)
  const timerSaveInterval = useRef<NodeJS.Timeout | null>(null)
  const hasCheckedForExistingJob = useRef<boolean>(false)
  const isResuming = useRef<boolean>(false)
  const abortControllerRef = useRef<AbortController | null>(null)
  const isLoadingFromCache = useRef<boolean>(false)
  const staleTypeRegenLockRef = useRef<boolean>(false)
  const handleRegenerateTasksRef = useRef<() => Promise<void>>(async () => {})
  // Preview anchoring to background fit box
  const previewContainerRef = useRef<HTMLDivElement>(null)
  const bgImgRef = useRef<HTMLImageElement>(null)
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 })
  const [bgFit, setBgFit] = useState<{ left: number; top: number; width: number; height: number }>({ left: 0, top: 0, width: 0, height: 0 })
  const bgFitKey = `${Math.round(bgFit.width)}x${Math.round(bgFit.height)}`
  const bgReadyRef = useRef<boolean>(false)
  // Read preview aspect saved in Step 5
  const previewAspect = useMemo<'portrait' | 'landscape' | 'square'>(() => {
    try {
      const v = localStorage.getItem('cs_step5_layer_preview_aspect')
      if (v === 'portrait' || v === 'landscape' || v === 'square') return v
    } catch { }
    return 'portrait'
  }, [])

  // Job persistence functions
  // Guard: only save when job's studyId matches current cs_study_id (prevents stale polling from overwriting when user switched studies)
  const saveJobState = (jobId: string, status: JobStatus, startTime: number, studyId?: string) => {
    try {
      // Don't overwrite if user has switched to a different study (e.g. via Continue Editing)
      if (studyId && typeof window !== 'undefined') {
        try {
          const raw = localStorage.getItem('cs_study_id')
          const currentStudyId = raw ? (() => { try { const p = JSON.parse(raw); return typeof p === 'string' ? p : String(p) } catch { return raw } })() : null
          if (currentStudyId && currentStudyId !== studyId) {
            console.log('[Step7] Skipping saveJobState - current study', currentStudyId, '!= job study', studyId)
            return
          }
        } catch { }
      }
      const jobState = {
        jobId,
        status,
        startTime,
        progress: status.progress || 0,
        timestamp: Date.now(),
        studyId: studyId || null
      }
      localStorage.setItem('cs_step7_job_state', JSON.stringify(jobState))
      console.log('[Step7] Saved job state with progress:', jobState.progress + '%', studyId ? `and study_id: ${studyId}` : '')

      // Also persist study_id separately if available (only when study matches)
      if (studyId) {
        try {
          localStorage.setItem('cs_study_id', JSON.stringify(studyId))
          console.log('[Step7] Persisted study_id from job state:', studyId)
        } catch (storageError) {
          console.warn('Failed to store study_id from job state:', storageError)
        }
      }
    } catch (error) {
      console.warn('Failed to save job state:', error)
    }
  }

  const loadJobState = () => {
    try {
      const saved = localStorage.getItem('cs_step7_job_state')
      if (saved) {
        const jobState = JSON.parse(saved)
        console.log('[Step7] Loaded job state:', jobState)

        // Do NOT overwrite cs_study_id from job state - the page/navigation determines current study.
        // Overwriting caused wrong study to open when user clicked Continue Editing on a different study.

        // Check if job is still active (not completed or failed)
        // Accept both object format { status: { status: 'processing' } } and string/flat format
        const s = jobState.status
        const statusStr = typeof s === 'string' ? s : s?.status
        const isActive = statusStr === 'processing' || statusStr === 'pending' || statusStr === 'started'
        const isFailed = statusStr === 'failed'
        if (statusStr === 'cancelled') {
          clearJobState()
          return null
        }
        // A completed job still has to load its tasks. Keep the id so the
        // result endpoint can be called after a refresh.
        if (jobState.jobId && (isActive || statusStr === 'completed' || (!statusStr && !isFailed))) {
          return jobState
        } else {
          console.log('[Step7] Job state found but job is completed/failed, clearing...')
          clearJobState()
          return null
        }
      }
    } catch (error) {
      console.warn('Failed to load job state:', error)
    }
    return null
  }

  // Check if job is completed and fetch result. A processing job, including
  // one sitting at 90% while tasks are being stored, must not hit the result API.
  const checkAndFetchCompletedJob = async (jobId: string) => {
    try {
      console.log('[Step7] Checking if job is completed:', jobId)
      const status = await getTaskGenerationStatus(jobId)
      const action = resolveTaskGenerationUpdate(status)
      if (action.kind === 'cancelled') {
        finishCancelledGeneration()
        return true
      }
      if (action.kind === 'failed') {
        handleTaskGenerationFailure(action.error)
        return true
      }
      if (action.kind !== 'fetch-result') {
        return false
      }
      const result = await getTaskGenerationResult(jobId)
      console.log('[Step7] getTaskGenerationResult returned:', result)
      if (result && result.tasks) {
        console.log('[Step7] Job was completed, fetching result and saving preview')

        // Ensure study_id is persisted from the result
        const studyId = result?.study_id || result?.metadata?.study_id
        if (studyId) {
          try {
            localStorage.setItem('cs_study_id', JSON.stringify(studyId))
            console.log('[Step7] Persisted study_id from completed job result:', studyId)
          } catch (storageError) {
            console.warn('Failed to store study_id from completed job result:', storageError)
          }
        }

        savePreviewAndComplete(result)
        clearJobState()
        clearTimerState()
        stopTimerSaving()
        setJobStartTime(null)
        setHighestProgress(0)
        return true
      } else {
        console.log('[Step7] Job not completed or no tasks in result:', {
          hasResult: !!result,
          hasTasks: !!(result && result.tasks),
          resultKeys: result ? Object.keys(result) : []
        })
      }
    } catch (error) {
      if (isTaskResultNotReady(error)) return false
      console.log('[Step7] Job not completed or error fetching result:', error)
    }
    return false
  }

  const clearPersistedJobState = () => {
    try {
      localStorage.removeItem('cs_step7_job_state')
      console.log('[Step7] Cleared persisted job state')
    } catch (error) {
      console.warn('Failed to clear persisted job state:', error)
    }
  }

  const clearJobState = () => {
    clearPersistedJobState()
    clearGenerationError()

    // Reset all related React state variables immediately
    setJobStatus(null)
    setIsPolling(false)
    setPollingError(null)
    setJobStartTime(null)
    setHighestProgress(0)
    setCountdownSeconds(0)
    countdownRef.current = 0
    isResuming.current = false

    console.log('[Step7] Reset all job-related state variables')
  }

  const finishCancelledGeneration = () => {
    activeGenerationJobRef.current = null
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
    clearJobState()
    setIsGenerating(false)
    setIsPolling(false)
    isResuming.current = false
    setGenerationNotice("Task generation cancelled. Generate again to start from 0%.")
  }

  const handleCancelGeneration = async () => {
    const jobId = jobStatus?.job_id || loadJobState()?.jobId
    if (!jobId || cancellingGeneration) return
    setCancellingGeneration(true)
    activeGenerationJobRef.current = null
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
    try {
      await cancelTaskGeneration(jobId)
    } catch (error) {
      console.warn('[Step7] Cancel request failed', error)
    } finally {
      clearJobState()
      setIsGenerating(false)
      setIsPolling(false)
      isResuming.current = false
      setGenerationNotice("Task generation cancelled. Generate again to start from 0%.")
      setCancellingGeneration(false)
    }
  }

  const handleTaskGenerationFailure = (errorMessage: string) => {
    if ((errorMessage || "").trim() === TASK_GENERATION_CANCELLED_MESSAGE) {
      finishCancelledGeneration()
      return
    }
    const message = (errorMessage || 'Task generation failed.').trim()
    console.error('[Step7] Task generation failed:', message)

    clearPersistedJobState()
    clearTimerState()
    stopTimerSaving()
    saveGenerationError(message)

    setPollingError(message)
    setJobStatus({ status: 'failed', error: message, progress: 0 })
    setIsPolling(false)
    setIsGenerating(false)
    setHighestProgress(0)
    setJobStartTime(null)
    isResuming.current = false

    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
  }

  const handleRetryTaskGeneration = async () => {
    if (isReadOnly || isGenerating || isPolling) return
    clearGenerationError()
    setPollingError(null)
    setJobStatus(null)
    setHighestProgress(0)
    await generateNow()
  }

  const handleGoToStudyStructure = () => {
    try {
      localStorage.setItem('cs_flash_message', JSON.stringify({
        type: 'error',
        message: 'Task generation could not complete. Please add more elements/categories in Step 5 and try again.',
      }))
      localStorage.setItem('cs_current_step', '5')
      window.location.href = '/home/create-study'
    } catch { /* ignore */ }
  }

  // Timer persistence functions
  const saveTimerState = (seconds: number) => {
    try {
      const timerState = {
        seconds,
        timestamp: Date.now()
      }
      localStorage.setItem('cs_step7_timer_state', JSON.stringify(timerState))
    } catch (error) {
      console.warn('Failed to save timer state:', error)
    }
  }

  const loadTimerState = () => {
    try {
      const saved = localStorage.getItem('cs_step7_timer_state')
      if (saved) {
        const timerState = JSON.parse(saved)
        return timerState
      }
    } catch (error) {
      console.warn('Failed to load timer state:', error)
    }
    return null
  }

  const clearTimerState = () => {
    try {
      localStorage.removeItem('cs_step7_timer_state')
      console.log('[Step7] Cleared timer state')
    } catch (error) {
      console.warn('Failed to clear timer state:', error)
    }
  }

  // Start 5-second interval timer saving
  const startTimerSaving = () => {
    // Clear any existing interval
    if (timerSaveInterval.current) {
      clearInterval(timerSaveInterval.current)
    }

    // Save timer every 5 seconds
    timerSaveInterval.current = setInterval(() => {
      saveTimerState(countdownRef.current)
    }, 5000)

    console.log('[Step7] Started 5-second timer saving')
  }

  // Stop timer saving
  const stopTimerSaving = () => {
    if (timerSaveInterval.current) {
      clearInterval(timerSaveInterval.current)
      timerSaveInterval.current = null
      console.log('[Step7] Stopped timer saving')
    }
  }

  // Resume subscription for existing job (WebSocket with polling fallback; signal cancels on unmount)
  const resumeJobPolling = (jobId: string, signal?: AbortSignal) => {
    if (isResuming.current) {
      console.log('[Step7] Already resuming, skipping duplicate call')
      return
    }

    isResuming.current = true
    activeGenerationJobRef.current = jobId
    console.log('[Step7] Resuming task generation for job:', jobId, '(WebSocket with fallback)')
    setIsPolling(true)
    setPollingError(null)

    const onProgress = (status: JobStatus) => {
      console.log('[Step7] Resumed job status update:', {
        job_id: status?.job_id,
        status: status?.status,
        progress: status?.progress,
        message: status?.message
      })

      const currentProgress = typeof status?.progress === 'number' ? status.progress : 0
      const newHighestProgress = Math.max(highestProgress, currentProgress)
      setHighestProgress(newHighestProgress)

      const monotonicStatus = presentTaskGenerationStatus({
        ...status,
        progress: newHighestProgress
      })

      setJobStatus(monotonicStatus)
      setIsPolling(status.status === 'processing' || status.status === 'pending')

      const currentJobState = loadJobState()
      const studyId = currentJobState?.studyId || (() => {
        try {
          const stored = localStorage.getItem('cs_study_id')
          return stored ? JSON.parse(stored) : null
        } catch {
          return null
        }
      })()
      saveJobState(jobId, monotonicStatus, jobStartTime || Date.now(), studyId)
    }

    const onComplete = async () => {
      if (signal?.aborted) return
      if (activeGenerationJobRef.current !== jobId) return
      try {
        console.log('[Step7] Resumed job completed, fetching result...')
        const result = await getTaskGenerationResult(jobId)
        if (!result) return
        savePreviewAndComplete(result)
        clearJobState()
        clearTimerState()
        stopTimerSaving()
        setJobStartTime(null)
        setHighestProgress(0)
        setIsPolling(false)
        isResuming.current = false
      } catch (error) {
        if (isTaskResultNotReady(error)) {
          window.setTimeout(() => { void onComplete() }, 5000)
          return
        }
        const err = error as { message?: string }
        handleTaskGenerationFailure(err?.message || 'Task generation failed.')
      }
    }

    const onError = (error: string) => {
      handleTaskGenerationFailure(error || 'Task generation failed.')
    }

    const studyId = (() => {
      const currentJobState = loadJobState()
      if (currentJobState?.studyId) return currentJobState.studyId
      try {
        const stored = localStorage.getItem('cs_study_id')
        return stored ? JSON.parse(stored) : null
      } catch {
        return null
      }
    })()

    if (studyId) {
      registerJob({
        jobId,
        studyId: String(studyId),
        jobKind: 'task_generation',
        status: 'processing',
      })
    }

    const unsubscribe = subscribeTaskGenerationStatus(
      jobId,
      onProgress,
      () => {
        void onComplete()
      },
      onError,
      signal
    )

    if (signal) {
      signal.addEventListener('abort', () => {
        unsubscribe()
        isResuming.current = false
      }, { once: true })
    }
  }

  // Persist preview and mark step completed when full result is ready
  const savePreviewAndComplete = (result: any) => {
    console.log('[Step7] savePreviewAndComplete called with result:', result)
    if (!result) {
      console.log('[Step7] No result provided, skipping save')
      return
    }

    const currentType = getCurrentStudyType()
    const resultType = normalizeResultStudyType(result?.metadata?.study_type || result?.study_type)
    // Discard late results from a previous study type after the user changed type.
    if (currentType && resultType && resultType !== currentType) {
      console.warn('[Step7] Discarding task result for mismatched study type:', { currentType, resultType })
      return
    }

    const effectiveType = currentType || resultType

    try {
      console.log('[Step7] Saving preview and completing. totals:', {
        respondents: result?.metadata?.number_of_respondents,
        total_tasks: result?.metadata?.total_tasks,
        tasks_per_consumer: result?.metadata?.tasks_per_consumer,
        metadata_keys: result?.metadata ? Object.keys(result.metadata) : [],
        hasTasks: !!result.tasks,
        tasksKeys: result.tasks ? Object.keys(result.tasks) : []
      })
      setMatrix(result)

      // Extract tasks from different possible structures
      let previewTasks = []
      if (result.tasks && Array.isArray(result.tasks)) {
        // If tasks is an array, take the first one
        previewTasks = result.tasks[0] || []
      } else if (result.tasks && typeof result.tasks === 'object') {
        // If tasks is an object with numbered keys, get the first respondent
        const taskKeys = Object.keys(result.tasks).sort((a, b) => Number(a) - Number(b))
        if (taskKeys.length > 0) {
          previewTasks = result.tasks[taskKeys[0]] || []
        }
      }

      console.log('[Step7] Extracted preview tasks:', {
        hasResultTasks: !!result.tasks,
        resultTasksType: typeof result.tasks,
        resultTasksKeys: result.tasks ? Object.keys(result.tasks) : [],
        previewTasksLength: previewTasks.length
      })

      // Build transforms map from result.layers by name -> transform
      const transformsMap: Record<string, { x: number; y: number; width: number; height: number }> = {}
      try {
        const layersArr = result?.layers
        if (Array.isArray(layersArr)) {
          layersArr.forEach((l: any) => {
            if (l && l.name && l.transform) {
              const t = l.transform
              transformsMap[String(l.name)] = {
                x: typeof t.x === 'number' ? t.x : 0,
                y: typeof t.y === 'number' ? t.y : 0,
                width: typeof t.width === 'number' ? t.width : 100,
                height: typeof t.height === 'number' ? t.height : 100,
              }
            }
          })
        }
      } catch { }

      const metadata = {
        ...(result.metadata || {}),
        ...(effectiveType ? { study_type: effectiveType } : {}),
      }
      const previewData: any = {
        metadata,
        preview_tasks: previewTasks,
        total_respondents: result.metadata?.number_of_respondents || 0,
        total_tasks: result.metadata?.total_tasks || 0,
        // Persist transforms with preview so we can render without full result later
        preview_layers_transforms: transformsMap
      }

      // If the full tasks matrix is present on the result, persist it too so CSV/exports
      // can include all respondents when resuming. Keep preview_tasks for fast rendering.
      // Do NOT persist the full `tasks` matrix to localStorage (can be large).
      // Keep only `preview_tasks` and metadata so UI can render a preview fast.
      // Full task matrix should be fetched from the backend via `getStudyDetails` when needed.
      console.log('[Step7] Preview data to save:', previewData)
      console.log('[Step7] Persisting cs_step7_matrix')
      localStorage.setItem('cs_step7_matrix', JSON.stringify(previewData))
      console.log('[Step7] ✅ Successfully saved preview data to localStorage')
    } catch (storageError) {
      console.warn('Failed to store preview data:', storageError)
    }
    // Mark step 7 as completed
    try {
      console.log('[Step7] Marking step7 as completed')
      localStorage.setItem(
        'cs_step7_tasks',
        JSON.stringify({ completed: true, timestamp: Date.now(), ...(effectiveType ? { study_type: effectiveType } : {}) })
      )
      // Mark step 8 as completed too so it shows as blue in stepper
      localStorage.setItem('cs_step8', JSON.stringify({ completed: true }))
      // Dispatch custom event to trigger Stepper refresh (storage event only fires for other tabs)
      window.dispatchEvent(new CustomEvent('stepDataChanged'))
      onDataChange?.()
    } catch { }
  }

  // The notification bell and this page share one job list. When generation
  // finishes, load the tasks here even if the bell is closed. Grid, text,
  // video, layer, and hybrid all come back from the same result endpoint.
  useEffect(() => {
    let studyId: string | null = null
    try {
      const raw = localStorage.getItem('cs_study_id')
      studyId = raw ? (() => { try { const p = JSON.parse(raw); return typeof p === 'string' ? p : String(p) } catch { return raw } })() : null
    } catch { /* ignore */ }

    const activeJobs = jobs.filter((job) =>
      job.jobKind === 'task_generation' &&
      job.jobId &&
      (job.status === 'pending' || job.status === 'started' || job.status === 'processing') &&
      (!studyId || job.studyId === studyId)
    )
    if (activeJobs.length > 0) {
      activeJobs.sort((a, b) => b.updatedAt - a.updatedAt)
      latestTaskJobIdRef.current = activeJobs[0].jobId || null
    }

    const targetId = latestTaskJobIdRef.current
    if (!targetId || appliedTaskResultJobRef.current === targetId) return
    const finished = jobs.find((job) => job.jobId === targetId && job.status === 'completed')
    if (!finished) return

    appliedTaskResultJobRef.current = targetId
    const controller = abortControllerRef.current
    const applyResult = async (attempt: number) => {
      try {
        const result = await getTaskGenerationResult(targetId)
        if (!result?.tasks) {
          if (attempt < 2) {
            window.setTimeout(() => { void applyResult(attempt + 1) }, 1500)
            return
          }
          appliedTaskResultJobRef.current = null
          return
        }
        savePreviewAndComplete(result)
        clearJobState()
        clearTimerState()
        stopTimerSaving()
        setJobStartTime(null)
        setHighestProgress(0)
        setIsGenerating(false)
        setIsPolling(false)
        if (abortControllerRef.current === controller) controller?.abort()
      } catch (error) {
        console.log('[Step7] Result not ready yet:', error)
        if (isTaskResultNotReady(error)) {
          window.setTimeout(() => { void applyResult(attempt) }, 5000)
          return
        }
        if (attempt < 2) {
          window.setTimeout(() => { void applyResult(attempt + 1) }, 1500)
          return
        }
        appliedTaskResultJobRef.current = null
        const err = error as { message?: string }
        if (err?.message) handleTaskGenerationFailure(err.message)
      }
    }
    void applyResult(0)
  }, [jobs])

  const generateNow = async () => {
    if (isReadOnly) return
    try {
      // Check if there's already a job in progress in localStorage
      const existingJobState = loadJobState()
      console.log('[Step7] generateNow called, checking existing job state:', existingJobState)

      // Only prevent new generation if there's an active job (processing/pending)
      if (existingJobState && existingJobState.status &&
        (existingJobState.status.status === 'processing' || existingJobState.status.status === 'pending')) {
        console.log('[Step7] Job already in progress, not starting new generation')
        return
      }

      // If there's a completed/failed job state, clear it and continue
      if (existingJobState) {
        console.log('[Step7] Found completed/failed job state, clearing and starting new generation')
        clearJobState()
      }

      // Ensure we start with a completely clean state
      setJobStatus(null)
      setHighestProgress(0)
      setJobStartTime(null)
      setIsPolling(false)
      setPollingError(null)
      clearGenerationError()

      // Force a brief delay to ensure state is reset before starting new generation
      await new Promise(resolve => setTimeout(resolve, 100))

      setIsGenerating(true)
      setGenerationNotice(null)
      activeGenerationJobRef.current = null
      clearJobState() // Clear any existing job state
      clearTimerState() // Clear timer state for new job
      stopTimerSaving() // Stop any existing timer saving
      timerInitialized.current = false // Reset timer initialization
      // Ensure we don't show stale preview while a new background job runs
      try { console.log('[Step7] Clearing cached cs_step7_matrix'); localStorage.removeItem('cs_step7_matrix') } catch { }
      setMatrix(null)

      const payload = buildTaskGenerationPayloadFromLocalStorage()
      console.log('[Step7] Submitting task generation payload')
      console.log('[Step7] Payload includes study_id:', !!payload.study_id, payload.study_id)

      const hasDesignConstraints = payload.study_type === 'layer' && Array.isArray(payload.design_constraints) && payload.design_constraints.length > 0
      if (hasDesignConstraints) {
        console.log('[Step7] Validating layer design constraints before task generation')
        const validation = await validateDesignConstraints(payload)
        if (!validation.feasible) {
          const suggestions = Array.isArray(validation.suggestions) && validation.suggestions.length > 0
            ? ` ${validation.suggestions.join(' ')}`
            : ''
          const validationMessage = `${validation.reason}${suggestions}`
          handleTaskGenerationFailure(validationMessage)
          return
        }
      }

      const ac = new AbortController()
      abortControllerRef.current = ac

      // Use the polling-enabled generation (this handles both immediate and background jobs)
      const data = await generateTasksWithPolling(payload, (status) => {
        if (status?.job_id) activeGenerationJobRef.current = status.job_id
        console.log('[Step7] Job status update:', {
          job_id: status?.job_id,
          status: status?.status,
          progress: status?.progress,
          message: status?.message
        })

        // Ensure progress never decreases from the highest value reached
        const currentProgress = typeof status?.progress === 'number' ? status.progress : 0
        const newHighestProgress = Math.max(highestProgress, currentProgress)
        setHighestProgress(newHighestProgress)

        // Create a modified status object with monotonic progress.
        // 90% while still processing is the database save, not a finished matrix.
        const monotonicStatus = presentTaskGenerationStatus({
          ...status,
          progress: newHighestProgress
        })

        setJobStatus(monotonicStatus)
        setIsPolling(status.status === 'processing' || status.status === 'pending')

        // Save job state for persistence across browser sessions
        if (status.job_id && (status.status === 'processing' || status.status === 'pending')) {
          const startTime = jobStartTime || Date.now()
          setJobStartTime(startTime)
          // Get study_id from localStorage or from the status
          const studyId = (() => {
            try {
              const stored = localStorage.getItem('cs_study_id')
              return stored ? JSON.parse(stored) : null
            } catch {
              return null
            }
          })()
          saveJobState(status.job_id, monotonicStatus, startTime, studyId)
        }

        if (status.status === 'completed') {
          // The result will be fetched separately via getTaskGenerationResult
          // This callback is just for status updates during polling
        }
      }, ac.signal, {
        registerJob: (input) => registerJob({ ...input, jobKind: 'task_generation' }),
        watchJob: (jobId, callbacks) =>
          watchJob(jobId, {
            onProgress: (job) =>
              callbacks.onProgress?.({
                jobId,
                progress: job.progress,
                message: job.message,
                status: job.status,
              }),
            onComplete: () => callbacks.onComplete?.(),
            onError: (job, error) =>
              callbacks.onError?.(
                job.status === "cancelled" ? TASK_GENERATION_CANCELLED_MESSAGE : error
              ),
          }),
      })

      console.log('[Step7] generateTasksWithPolling returned:', {
        hasData: !!data,
        hasTasks: !!(data?.tasks),
        hasMetadata: !!(data?.metadata),
        dataKeys: data ? Object.keys(data) : []
      })

      // Check if this is a completed background job result or immediate result
      const dataJobId = (data as any)?.job_id || (data as any)?.metadata?.job_id || (data as any)?.data?.job_id
      const hasTasks = !!(data?.tasks && Object.keys(data.tasks).length > 0)

      if (hasTasks) {
        // We have actual task data (either immediate or completed background job)
        console.log('[Step7] ✅ Task data received, processing...')
        console.log('[Step7] ✅ Calling savePreviewAndComplete with data:', data)
        savePreviewAndComplete(data)
        clearJobState() // Clear job state when result endpoint returns data
      } else if (dataJobId) {
        // Background job started but not completed yet
        console.log('[Step7] Background job started; id:', dataJobId)
      } else {
        // Immediate generation without background job
        console.log('[Step7] Immediate generation response received (no job).')
        setMatrix(data)

        // Store only preview data (1 respondent) to avoid localStorage limit
        try {
          // If backend returns a study_id in the task generation response, persist it for fast launch
          try {
            const possibleStudyIdCandidates: Array<string | undefined> = [
              data?.study_id,
              data?.id,
              data?.data?.id,
              data?.metadata?.study_id,
              data?.metadata?.id,
              data?.study?.id,
            ]
            const possibleStudyId = possibleStudyIdCandidates.find((v) => typeof v === 'string' && v.length > 0)
            if (possibleStudyId) {
              console.log('[Step7] Persisting cs_study_id', possibleStudyId)
              localStorage.setItem('cs_study_id', JSON.stringify(String(possibleStudyId)))

            } else {
              console.warn('No study_id found in task generation response; fast launch will fall back if needed.')
            }
          } catch (idStoreErr) {
            console.warn('Failed to store study id from task generation response:', idStoreErr)
          }

          // Extract tasks from different possible structures (same logic as savePreviewAndComplete)
          let previewTasks = []
          if (data.tasks && Array.isArray(data.tasks)) {
            previewTasks = data.tasks[0] || []
          } else if (data.tasks && typeof data.tasks === 'object') {
            const taskKeys = Object.keys(data.tasks).sort((a, b) => Number(a) - Number(b))
            if (taskKeys.length > 0) {
              previewTasks = data.tasks[taskKeys[0]] || []
            }
          }

          console.log('[Step7] Immediate generation - extracted preview tasks:', {
            hasDataTasks: !!data.tasks,
            dataTasksType: typeof data.tasks,
            dataTasksKeys: data.tasks ? Object.keys(data.tasks) : [],
            previewTasksLength: previewTasks.length
          })

          // Build transforms map if layers present on immediate response
          const transformsMap: Record<string, { x: number; y: number; width: number; height: number }> = {}
          try {
            const layersArr = data?.layers
            if (Array.isArray(layersArr)) {
              layersArr.forEach((l: any) => {
                if (l && l.name && l.transform) {
                  const t = l.transform
                  transformsMap[String(l.name)] = {
                    x: typeof t.x === 'number' ? t.x : 0,
                    y: typeof t.y === 'number' ? t.y : 0,
                    width: typeof t.width === 'number' ? t.width : 100,
                    height: typeof t.height === 'number' ? t.height : 100,
                  }
                }
              })
            }
          } catch { }

          const immediateType = getCurrentStudyType() || normalizeResultStudyType(data?.metadata?.study_type)
          const immediateResultType = normalizeResultStudyType(data?.metadata?.study_type)
          if (immediateType && immediateResultType && immediateResultType !== immediateType) {
            console.warn('[Step7] Discarding immediate task result for mismatched study type:', {
              currentType: immediateType,
              resultType: immediateResultType,
            })
            return
          }

          const previewData: any = {
            metadata: {
              ...(data.metadata || {}),
              ...(immediateType ? { study_type: immediateType } : {}),
            },
            preview_tasks: previewTasks,
            total_respondents: data.metadata?.number_of_respondents || 0,
            total_tasks: data.metadata?.total_tasks || 0,
            preview_layers_transforms: transformsMap
          }

          // Do NOT persist the full `tasks` matrix to localStorage (can be large).
          // Persist only preview and metadata; fetch full tasks from backend when required.

          console.log('[Step7] Persisting cs_step7_matrix (immediate)')
          localStorage.setItem('cs_step7_matrix', JSON.stringify(previewData))

        } catch (storageError) {
          console.warn('Failed to store preview data:', storageError)
          // Still mark as completed even if storage fails
        }

        // Mark step 7 as completed
        console.log('[Step7] Marking step7 as completed (immediate)')
        const stampType = getCurrentStudyType() || normalizeResultStudyType(data?.metadata?.study_type)
        localStorage.setItem(
          'cs_step7_tasks',
          JSON.stringify({ completed: true, timestamp: Date.now(), ...(stampType ? { study_type: stampType } : {}) })
        )
        // Mark step 8 as completed too
        localStorage.setItem('cs_step8', JSON.stringify({ completed: true }))
        clearJobState() // Clear job state when completed
        clearTimerState() // Clear timer state when completed
        stopTimerSaving() // Stop timer saving when completed
        setJobStartTime(null)
        setHighestProgress(0) // Clear highest progress when job completes
        window.dispatchEvent(new CustomEvent('stepDataChanged'))
        onDataChange?.()
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        console.log('[Step7] Task generation polling aborted (unmounted)')
        return
      }
      console.error('Task generation error:', e)
      const err: any = e
      const message = err?.data?.detail || err?.message || 'Task generation failed.'
      const textMsg = typeof message === 'string' ? message : JSON.stringify(message)
      handleTaskGenerationFailure(textMsg)
    } finally {
      setIsGenerating(false)
      setIsPolling(false)
    }
  }

  // Check for existing job on mount - ONLY ONCE
  useEffect(() => {
    if (hasCheckedForExistingJob.current) {
      console.log('[Step7] Already checked for existing job, skipping')
      return
    }

    console.log('[Step7] Component mounted, checking for existing job...')
    hasCheckedForExistingJob.current = true

    const existingJobState = loadJobState()
    console.log('[Step7] Checking for existing job state:', existingJobState)

    let shouldCheckCachedMatrix = false
    if (existingJobState && (existingJobState.jobId || existingJobState.status?.job_id)) {
      const jobId = existingJobState.jobId || existingJobState.status?.job_id
      // Verify job belongs to current study - don't resume if user switched to a different study
      const jobStudyId = existingJobState.studyId
      let currentStudyId: string | null = null
      try {
        const raw = localStorage.getItem('cs_study_id')
        currentStudyId = raw ? (() => { try { const p = JSON.parse(raw); return typeof p === 'string' ? p : String(p) } catch { return raw } })() : null
      } catch { }
      if (jobStudyId && currentStudyId && jobStudyId !== currentStudyId) {
        console.log('[Step7] Job belongs to different study (job:', jobStudyId, 'current:', currentStudyId, '), clearing it')
        clearPersistedJobState()
        clearTimerState()
        shouldCheckCachedMatrix = true
      } else {
        console.log('[Step7] ✅ Found existing job, checking if completed:', jobId)

        // Create AbortController early so cleanup can abort if user navigates away during checkAndFetchCompletedJob
        const ac = new AbortController()
        abortControllerRef.current = ac

        // First check if the job is already completed
        checkAndFetchCompletedJob(jobId).then((isCompleted) => {
          if (ac.signal.aborted) return
          if (isCompleted) {
            console.log('[Step7] ✅ Job was already completed, preview loaded')
            return
          }

          console.log('[Step7] ✅ Job still in progress, resuming:', jobId)
          setJobStatus(presentTaskGenerationStatus(existingJobState.status || { status: 'processing', progress: existingJobState.progress }))
          setJobStartTime(existingJobState.startTime)
          setHighestProgress(existingJobState.status?.progress || existingJobState.progress || 0)
          setIsPolling(true)

          // Load timer state
          const savedTimer = loadTimerState()
          if (savedTimer) {
            setCountdownSeconds(savedTimer.seconds)
            countdownRef.current = savedTimer.seconds
            timerInitialized.current = true
          }

          // Resume polling with abort signal for unmount
          resumeJobPolling(jobId, ac.signal)
        })
        return
      }
    }
    if (!existingJobState || shouldCheckCachedMatrix) {
      console.log('[Step7] ❌ No existing job found' + (shouldCheckCachedMatrix ? ' (job belongs to different study)' : ''))

      // Check for cached matrix
      try {
        const cached = localStorage.getItem('cs_step7_matrix')
        if (cached) {
          // Keep stale preview in localStorage for revert, but do not treat it as completed UI state.
          if (areGeneratedTasksStale()) {
            console.log('[Step7] Cached matrix is stale for current study type; not loading as completed')
            setMatrix(null)
            return
          }

          console.log('[Step7] Found cached matrix, loading it')
          isLoadingFromCache.current = true
          const matrixData = JSON.parse(cached)

          // Clear job state only if it belongs to current study (cached matrix = completed tasks for current study)
          // When job belongs to different study (shouldCheckCachedMatrix), preserve it for when user returns
          const jobBelongsToOtherStudy = shouldCheckCachedMatrix && existingJobState?.studyId
          if (!jobBelongsToOtherStudy) {
            clearJobState()
          }
          clearTimerState()
          stopTimerSaving()
          setJobStartTime(null)
          setHighestProgress(0)
          setIsPolling(false)
          setJobStatus(null)

          // Set matrix after clearing state to ensure timer doesn't start
          setMatrix(matrixData)
          // Also mark step 8 as completed if step 7 is done
          localStorage.setItem('cs_step8', JSON.stringify({ completed: true }))
          window.dispatchEvent(new CustomEvent('stepDataChanged'))

          console.log('[Step7] Loaded cached matrix:', {
            hasMetadata: !!matrixData.metadata,
            hasPreviewTasks: !!matrixData.preview_tasks,
            totalRespondents: matrixData.total_respondents,
            totalTasks: matrixData.total_tasks
          })
          console.log('[Step7] ✅ Cleared timer and job state for completed tasks')
        } else {
          console.log('[Step7] No cached matrix found')
          const savedError = loadGenerationError()
          if (savedError) {
            console.log('[Step7] Restoring previous generation failure state')
            setPollingError(savedError)
            setJobStatus({ status: 'failed', error: savedError, progress: 0 })
          }
        }
      } catch (error) {
        console.log('[Step7] Error loading cached matrix:', error)
      }
    }
  }, [])

  // Handle active prop changes - resume polling if we have job state but are not polling (e.g. came back from home)
  useEffect(() => {
    if (!active) return

    // If we have job state and we're not polling, try to resume (handles "went home and came back" and key-remount races)
    let existingJobState = loadJobState()
    const hasCachedMatrix = localStorage.getItem('cs_step7_matrix')

    if (existingJobState && (existingJobState.jobId || existingJobState.status?.job_id)) {
      const foreignStudyId = existingJobState.studyId
      let openStudyId: string | null = null
      try {
        const raw = localStorage.getItem('cs_study_id')
        openStudyId = raw ? (() => { try { const p = JSON.parse(raw); return typeof p === 'string' ? p : String(p) } catch { return raw } })() : null
      } catch { }
      if (foreignStudyId && openStudyId && foreignStudyId !== openStudyId) {
        console.log('[Step7] Clearing job state for a different study before generation')
        clearPersistedJobState()
        clearTimerState()
        existingJobState = null
      }
    }

    if (existingJobState && (existingJobState.jobId || existingJobState.status?.job_id)) {
      if (isPolling) {
        console.log('[Step7] ✅ Job already in progress, not starting new generation')
        return
      }
      // Have job state but not polling (e.g. we aborted when navigating away, or mount was aborted by key change) - resume
      const jobId = existingJobState.jobId || existingJobState.status?.job_id
      if (!isResuming.current) {
        console.log('[Step7] Step active with job state but not polling, resuming:', jobId)
        setJobStatus(presentTaskGenerationStatus(existingJobState.status || { status: 'processing', progress: existingJobState.progress }))
        setJobStartTime(existingJobState.startTime)
        setHighestProgress(existingJobState.status?.progress ?? existingJobState.progress ?? 0)
        setIsPolling(true)
        const ac = new AbortController()
        abortControllerRef.current = ac
        const savedTimer = loadTimerState()
        if (savedTimer) {
          setCountdownSeconds(savedTimer.seconds)
          countdownRef.current = savedTimer.seconds
          timerInitialized.current = true
        }
        resumeJobPolling(jobId, ac.signal)
      }
      return
    }

    if (!hasCheckedForExistingJob.current) return

    console.log('[Step7] Step became active')

    // Study type changed after tasks were generated: regenerate only when structure for the new type is ready.
    // Keep the old preview in localStorage until regenerate clears it (supports reverting the type).
    if (areGeneratedTasksStale()) {
      console.log('[Step7] Tasks are stale for current study type')
      setMatrix(null)
      if (!isStudyStructureReadyForCurrentType()) {
        const msg =
          'Study type changed after tasks were generated. Complete Study Structure for the new type, then return here to regenerate tasks.'
        setPollingError(msg)
        setJobStatus({ status: 'failed', error: msg, progress: 0 })
        return
      }
      if (isGenerating || isPolling || staleTypeRegenLockRef.current) return
      console.log('[Step7] Structure ready — regenerating tasks for new study type')
      staleTypeRegenLockRef.current = true
      void handleRegenerateTasksRef.current().finally(() => {
        staleTypeRegenLockRef.current = false
      })
      return
    }

    if (hasCachedMatrix && matrix) {
      console.log('[Step7] ✅ Matrix already loaded, not starting new generation')
      return
    }

    if (hasCachedMatrix && !matrix) {
      console.log('[Step7] Loading cached matrix')
      try {
        setMatrix(JSON.parse(hasCachedMatrix))
      } catch (error) {
        console.error('[Step7] Error loading cached matrix:', error)
        generateNow()
      }
      return
    }

    const savedError = loadGenerationError()
    if (savedError) {
      console.log('[Step7] Previous generation failed, waiting for user to retry')
      setPollingError(savedError)
      setJobStatus({ status: 'failed', error: savedError, progress: 0 })
      return
    }

    // Only generate if no job and no cached matrix.
    // Videos are already processed before this step, so generation starts the same way as other study types.
    console.log('[Step7] No job or matrix found, starting generation')
    generateNow()
  }, [active])

  // Abort polling on unmount so lingering poll doesn't overwrite storage when user navigates away
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort()
        abortControllerRef.current = null
        console.log('[Step7] Component unmounting, aborted polling')
      }
    }
  }, [])

  // Handle page visibility change - reconnect WebSocket when tab becomes visible
  useEffect(() => {
    if (!active) return

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      
      console.log('[Step7] Tab became visible, checking if reconnection needed...')
      
      // Check if we have an active job that should be polling
      const existingJobState = loadJobState()
      if (!existingJobState) {
        console.log('[Step7] No active job state found')
        return
      }
      
      const jobId = existingJobState.jobId || existingJobState.status?.job_id
      if (!jobId) {
        console.log('[Step7] No job ID in state')
        return
      }
      
      // Verify job belongs to current study
      const jobStudyId = existingJobState.studyId
      let currentStudyId: string | null = null
      try {
        const raw = localStorage.getItem('cs_study_id')
        currentStudyId = raw ? (() => { try { const p = JSON.parse(raw); return typeof p === 'string' ? p : String(p) } catch { return raw } })() : null
      } catch { /* ignore */ }
      
      if (jobStudyId && currentStudyId && jobStudyId !== currentStudyId) {
        console.log('[Step7] Job belongs to different study, clearing it')
        clearPersistedJobState()
        clearTimerState()
        return
      }
      
      const status = existingJobState.status?.status || existingJobState.status
      const isActiveJob = status === 'processing' || status === 'pending' || status === 'started'
      if (!isActiveJob || visibilityStatusCheckRef.current) return

      // Browser timers and sockets are throttled in hidden tabs. Always make one
      // authoritative status request when the tab returns, even when React still
      // believes polling is active.
      visibilityStatusCheckRef.current = true
      console.log('[Step7] Tab visible with active job, checking completion...')
      checkAndFetchCompletedJob(jobId).then((isCompleted) => {
        if (isCompleted) {
          console.log('[Step7] Job completed while tab was hidden')
          return
        }

        if (!isPolling && !isResuming.current) {
          console.log('[Step7] Resuming job polling after tab visibility change')
          setJobStatus(presentTaskGenerationStatus(existingJobState.status || { status: 'processing', progress: existingJobState.progress }))
          setJobStartTime(existingJobState.startTime)
          setHighestProgress(existingJobState.status?.progress ?? existingJobState.progress ?? 0)
          setIsPolling(true)

          const ac = new AbortController()
          abortControllerRef.current = ac

          const savedTimer = loadTimerState()
          if (savedTimer) {
            setCountdownSeconds(savedTimer.seconds)
            countdownRef.current = savedTimer.seconds
            timerInitialized.current = true
          }

          resumeJobPolling(jobId, ac.signal)
        }
      }).catch((err) => {
        console.log('[Step7] Error checking job on visibility change:', err)
      }).finally(() => {
        visibilityStatusCheckRef.current = false
      })
    }
    
    document.addEventListener('visibilitychange', handleVisibilityChange)
    
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [active, isPolling])

  function getFromLS<T>(key: string, fallback: T): T {
    if (typeof window === 'undefined') return fallback
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) as T : fallback } catch { return fallback }
  }

  // derive stats safely from metadata or LS
  const respondentsFromLS = getFromLS('cs_step6', { respondents: undefined as any }).respondents
  const studyType = getFromLS('cs_step2', { type: 'grid' }).type
  const videoTasksNeedRegenerate = studyType === "video" && Boolean(matrix) && matrixStillHasRawVideo()

  const meta = (matrix as any)?.metadata || {}

  // Use preview data (1 respondent only) for display
  const rawTasks = (matrix as any)?.preview_tasks || (matrix as any)?.tasks
  let respondentBuckets: any[][] = []
  if (Array.isArray(rawTasks)) {
    respondentBuckets = [rawTasks] // Show only first respondent
  } else if (rawTasks && typeof rawTasks === 'object') {
    // If we have the old format, take only first respondent
    const keys = Object.keys(rawTasks).sort((a, b) => Number(a) - Number(b))
    respondentBuckets = keys.slice(0, 1).map((k) => rawTasks[k]) // Only first respondent
  }

  const numRespondents = meta.number_of_respondents ?? respondentsFromLS ?? '-'

  // Calculate tasks per respondent from available data
  let tasksPerRespondent = meta.tasks_per_consumer ?? '-'

  // If tasks_per_consumer is not available, calculate it from total_tasks and number_of_respondents
  if (tasksPerRespondent === '-' && typeof meta.total_tasks === 'number' && typeof meta.number_of_respondents === 'number' && meta.number_of_respondents > 0) {
    tasksPerRespondent = Math.round(meta.total_tasks / meta.number_of_respondents)
  }

  // If still not available, try to calculate from actual task data
  if (tasksPerRespondent === '-' && respondentBuckets.length > 0 && Array.isArray(respondentBuckets[0])) {
    tasksPerRespondent = respondentBuckets[0].length
  }

  // Calculate total tasks as tasks_per_respondent × number_of_respondents
  let totalTasks: any = '-'
  if (typeof tasksPerRespondent === 'number' && typeof numRespondents === 'number') {
    totalTasks = tasksPerRespondent * numRespondents
  } else if (meta.total_tasks) {
    totalTasks = meta.total_tasks
  } else if (respondentBuckets.length > 0) {
    totalTasks = respondentBuckets.reduce((sum, arr) => sum + (Array.isArray(arr) ? arr.length : 0), 0)
  }

  const elementsPerTask = meta.K ?? meta.elements_per_task ?? '-'

  // Map layer name -> transform from cached matrix preview (preferred) or result.layers
  const layerTransformsByName = useMemo(() => {
    const map: Record<string, { x: number; y: number; width: number; height: number }> = {}
    try {
      // Preferred: transforms saved with preview in localStorage matrix
      const fromPreview = (matrix as any)?.preview_layers_transforms
      if (fromPreview && typeof fromPreview === 'object') {
        Object.keys(fromPreview).forEach((k) => {
          const t = fromPreview[k]
          if (t) {
            map[String(k)] = {
              x: typeof t.x === 'number' ? t.x : 0,
              y: typeof t.y === 'number' ? t.y : 0,
              width: typeof t.width === 'number' ? t.width : 100,
              height: typeof t.height === 'number' ? t.height : 100,
            }
          }
        })
      }

      if (Object.keys(map).length > 0) return map

      // Fallback to result.layers if preview map not present
      const layersArr = (matrix as any)?.layers
      if (Array.isArray(layersArr)) {
        layersArr.forEach((l: any) => {
          if (l && l.name && l.transform) {
            const t = l.transform
            const norm = {
              x: typeof t.x === 'number' ? t.x : 0,
              y: typeof t.y === 'number' ? t.y : 0,
              width: typeof t.width === 'number' ? t.width : 100,
              height: typeof t.height === 'number' ? t.height : 100,
            }
            map[String(l.name)] = norm
          }
        })
      }

      // Additional fallback: Step 5 saved layers from localStorage
      if (Object.keys(map).length === 0) {
        try {
          const raw = localStorage.getItem('cs_step5_layer')
          if (raw) {
            const layersLS = JSON.parse(raw)
            if (Array.isArray(layersLS)) {
              layersLS.forEach((l: any) => {
                const base = l?.images?.[0]
                if (!l?.name || !base) return
                const norm = {
                  x: typeof base.x === 'number' ? base.x : 0,
                  y: typeof base.y === 'number' ? base.y : 0,
                  width: typeof base.width === 'number' ? base.width : 100,
                  height: typeof base.height === 'number' ? base.height : 100,
                }
                map[String(l.name)] = norm
              })
            }
          }
        } catch { }
      }
    } catch { }
    return map
  }, [matrix])

  const measurePreviewLayout = useCallback(() => {
    const el = previewContainerRef.current
    if (!el) return
    const cw = el.offsetWidth
    const ch = el.offsetHeight
    // Skip while hidden (display:none) — keeps last valid fit until step is visible again
    if (!cw || !ch) return

    setContainerSize({ width: cw, height: ch })

    const imgEl = bgImgRef.current
    const iw = imgEl?.naturalWidth || cw
    const ih = imgEl?.naturalHeight || ch
    if (!iw || !ih) {
      setBgFit({ left: 0, top: 0, width: cw, height: ch })
      return
    }
    const scale = Math.min(cw / iw, ch / ih)
    const w = iw * scale
    const h = ih * scale
    const left = (cw - w) / 2
    const top = (ch - h) / 2
    setBgFit({ left, top, width: w, height: h })
    bgReadyRef.current = true
  }, [])

  // Re-measure when step becomes visible, matrix loads, or container resizes (Edge may not
  // fire ResizeObserver when a hidden step is shown again — DevTools opening forces this).
  useEffect(() => {
    if (!active || studyType !== 'layer') return

    measurePreviewLayout()
    const delayIds = [0, 50, 100, 350, 800].map((ms) => setTimeout(measurePreviewLayout, ms))

    const ro = new ResizeObserver(() => measurePreviewLayout())
    const el = previewContainerRef.current
    if (el) ro.observe(el)

    const vv = window.visualViewport
    const onVvResize = () => measurePreviewLayout()
    if (vv) vv.addEventListener('resize', onVvResize)
    window.addEventListener('resize', measurePreviewLayout)

    return () => {
      delayIds.forEach(clearTimeout)
      ro.disconnect()
      if (vv) vv.removeEventListener('resize', onVvResize)
      window.removeEventListener('resize', measurePreviewLayout)
    }
  }, [active, studyType, matrix, measurePreviewLayout])

  // Compute additional derived statistics from preview data (first respondent only)
  const previewTasksForStats = Array.isArray(respondentBuckets?.[0]) ? respondentBuckets[0] : []
  const extractUrlsFromObject = (obj: any): string[] => {
    const found: string[] = []
    if (typeof obj === 'object' && obj !== null) {
      Object.values(obj).forEach((value: any) => {
        if (typeof value === 'string' && value.startsWith('http')) {
          found.push(value)
        } else if (typeof value === 'object' && value !== null) {
          found.push(...extractUrlsFromObject(value))
        }
      })
    }
    return found
  }
  const perTaskUrlCounts: number[] = previewTasksForStats.map((t: any) => {
    // Prefer explicit fields when available
    if (studyType === 'layer') {
      const elementsShown = t?.elements_shown || {}
      const elementsContent = t?.elements_shown_content || {}
      const visibleLayerKeys = Object.keys(elementsShown).filter((k) => elementsShown[k] === 1 && elementsContent[k])
      return visibleLayerKeys.length
    }

    // For grid and video studies, check if using new category format
    const gridData = localStorage.getItem(studyType === 'video' ? 'cs_step5_video' : 'cs_step5_grid')
    const isCategoryFormat = gridData && JSON.parse(gridData).length > 0 && JSON.parse(gridData)[0].title

    if (isCategoryFormat) {
      // New category format: count visible elements from elements_shown
      const shown = t?.elements_shown || {}
      return Object.keys(shown).filter(key => shown[key] === 1).length
    } else {
      // Legacy format: extract URLs as before
      const urlsFromShown: string[] = []
      const shown = t?.elements_shown || {}
      Object.keys(shown).forEach((k) => {
        if (k.endsWith('_content') && shown[k]) urlsFromShown.push(shown[k])
        if (k.includes('url') && shown[k] && typeof shown[k] === 'string' && shown[k].startsWith('http')) urlsFromShown.push(shown[k])
      })
      if (urlsFromShown.length > 0) return urlsFromShown.length
      if (Array.isArray(t?.elements)) {
        const fromElements = t.elements.filter((e: any) => e?.content && typeof e.content === 'string' && e.content.startsWith('http'))
        if (fromElements.length > 0) return fromElements.length
      }
      return extractUrlsFromObject(t).length
    }
  })
  const totalUrlsInPreview = perTaskUrlCounts.reduce((a, b) => a + b, 0)
  const avgElementsPerTaskPreview = perTaskUrlCounts.length ? (totalUrlsInPreview / perTaskUrlCounts.length) : 0
  const uniqueAssetsInPreview = (() => {
    const set = new Set<string>()
    previewTasksForStats.forEach((t: any) => extractUrlsFromObject(t).forEach((u) => set.add(u)))
    return set.size
  })()
  const estimatedTotalElementViews = (typeof numRespondents === 'number' && typeof tasksPerRespondent === 'number' && typeof elementsPerTask === 'number')
    ? numRespondents * tasksPerRespondent * elementsPerTask
    : '-'

  // Download all uploaded assets (from Step 5) as a ZIP
  const handleDownloadAssetsZip = async () => {
    if (isDownloadingAssets) return
    setIsDownloadingAssets(true)
    try {
      const grid = getFromLS<any[]>("cs_step5_grid", [])
      const layer = getFromLS<any[]>("cs_step5_layer", [])

      type Asset = { url: string; name: string }
      const assets: Asset[] = []

      // Collect grid assets
      if (Array.isArray(grid) && grid.length > 0) {
        grid.forEach((g: any, idx: number) => {
          if (g?.secureUrl) {
            const url: string = g.secureUrl
            const fromPath = (() => {
              try {
                const u = new URL(url)
                const last = u.pathname.split('/').filter(Boolean).pop() || `grid_${idx + 1}`
                return last
              } catch {
                const parts = url.split('?')[0].split('/')
                return parts[parts.length - 1] || `grid_${idx + 1}`
              }
            })()
            const ext = fromPath.includes('.') ? fromPath.split('.').pop() : 'jpg'
            assets.push({ url, name: g.name ? `${g.name}.${ext}` : fromPath })
          }
        })
      }

      // Collect layer assets
      if (Array.isArray(layer) && layer.length > 0) {
        layer.forEach((l: any, lIdx: number) => {
          const images = Array.isArray(l?.images) ? l.images : []
          images.forEach((img: any, iIdx: number) => {
            if (img?.secureUrl) {
              const url: string = img.secureUrl
              const fromPath = (() => {
                try {
                  const u = new URL(url)
                  const last = u.pathname.split('/').filter(Boolean).pop() || `layer_${lIdx + 1}_img_${iIdx + 1}`
                  return last
                } catch {
                  const parts = url.split('?')[0].split('/')
                  return parts[parts.length - 1] || `layer_${lIdx + 1}_img_${iIdx + 1}`
                }
              })()
              const ext = fromPath.includes('.') ? fromPath.split('.').pop() : 'png'
              const safeLayer = (l?.name || `Layer_${lIdx + 1}`).toString().replace(/[^a-z0-9_-]+/gi, '_')
              const baseName = img?.name || `Image_${iIdx + 1}`
              const safeBase = baseName.toString().replace(/[^a-z0-9_-]+/gi, '_')
              assets.push({ url, name: `${safeLayer}/${safeBase}.${ext}` })
            }
          })
        })
      }

      // Deduplicate by URL
      const deduped: Asset[] = []
      const seen = new Set<string>()
      assets.forEach(a => { if (!seen.has(a.url)) { seen.add(a.url); deduped.push(a) } })

      if (deduped.length === 0) {
        alert('No uploaded assets found to download.')
        return
      }

      const zip = new JSZip()
      // Fetch all assets in parallel
      const results = await Promise.allSettled(deduped.map(async (a) => {
        const res = await fetch(a.url)
        if (!res.ok) throw new Error(`Failed to fetch: ${a.url}`)
        const blob = await res.blob()
        zip.file(a.name, blob)
      }))

      const failed = results.filter(r => r.status === 'rejected')
      if (failed.length > 0) {
        console.warn(`${failed.length} assets failed to fetch and were skipped.`)
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' })
      const link = document.createElement('a')
      const url = URL.createObjectURL(zipBlob)
      link.href = url
      link.download = 'study-assets.zip'
      document.body.appendChild(link)
      link.click()
      setTimeout(() => {
        document.body.removeChild(link)
        URL.revokeObjectURL(url)
      }, 0)
    } catch (e) {
      console.error('Download assets ZIP failed', e)
      alert('Failed to prepare assets ZIP. Please try again.')
    } finally {
      setIsDownloadingAssets(false)
    }
  }

  const handleRegenerateTasks = async () => {
    console.log('[Step7] Regenerating tasks...')
    console.log('[Step7] Current state before regeneration:', {
      isGenerating,
      isPolling,
      jobStatus: jobStatus?.status,
      highestProgress,
      hasJobState: !!localStorage.getItem('cs_step7_job_state')
    })

    // Force clear all job-related state before regenerating
    console.log('[Step7] Clearing all job state for regeneration...')
    clearJobState()
    clearTimerState()
    stopTimerSaving()

    // Reset all state variables immediately
    setJobStatus(null)
    setHighestProgress(0)
    setJobStartTime(null)
    setIsPolling(false)
    setPollingError(null)
    setIsGenerating(false) // Reset generating state

    // Reset all refs
    timerInitialized.current = false
    hasCheckedForExistingJob.current = false
    isResuming.current = false
    isLoadingFromCache.current = false

    // Reset countdown timer to prevent brief timer display
    setCountdownSeconds(600)
    countdownRef.current = 600

    // Force a longer delay to ensure all state is cleared before starting new generation
    await new Promise(resolve => setTimeout(resolve, 300))

    console.log('[Step7] State after clearing:', {
      isGenerating,
      isPolling,
      jobStatus: jobStatus?.status,
      highestProgress
    })

    // Check if we have an existing study ID
    const existingStudyId = localStorage.getItem('cs_study_id')
    if (existingStudyId) {
      console.log('[Step7] Found existing study ID for regeneration:', existingStudyId)
    } else {
      console.log('[Step7] No existing study ID found, will create new study')
    }

    console.log('[Step7] Starting generateNow after state clearing...')
    await generateNow();
  }
  handleRegenerateTasksRef.current = handleRegenerateTasks

  // State for CSV download loading
  const [isDownloadingCSV, setIsDownloadingCSV] = useState(false)

  // Stream the requested respondent matrix from the backend. The browser never
  // downloads or parses the reserve respondent pool as JSON.
  const downloadMatrixCSV = async () => {
    if (isDownloadingCSV) return
    if (!matrix) {
      alert('No task generation data found. Please generate tasks first.')
      return
    }
    if (isPolling || (jobStatus && jobStatus.status !== 'completed')) {
      alert('Tasks are still being generated. Please wait for completion before downloading CSV.')
      return
    }

    const rawStudyId = localStorage.getItem('cs_study_id')
    if (!rawStudyId) {
      alert('The study could not be identified. Refresh the page and try again.')
      return
    }
    let studyId = rawStudyId
    try { studyId = String(JSON.parse(rawStudyId)) } catch { /* raw value */ }

    setIsDownloadingCSV(true)
    try {
      const { blob, filename } = await downloadTaskMatrixCsv(studyId)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.style.display = 'none'
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      const err = error as { message?: string; status?: number }
      // Allows frontend-first rolling deployments. Once the backend is updated,
      // the streaming path above is always used.
      if (err?.status === 404) {
        console.warn('[CSV] Streaming endpoint is unavailable; using legacy export once')
        setIsDownloadingCSV(false)
        await downloadMatrixCSVLegacy()
        return
      }
      console.error('[CSV] Streaming matrix export failed:', error)
      alert(err?.message || 'The matrix could not be downloaded. Please try again.')
    } finally {
      setIsDownloadingCSV(false)
    }
  }

  // Temporary rolling-deployment fallback for an older backend.
  const downloadMatrixCSVLegacy = async () => {
    const escapeCsvVal = (val: string | number | null | undefined): string => {
      if (val === null || val === undefined) return ''
      const str = String(val)
      if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
        return `"${str.replace(/"/g, '""')}"`
      }
      return str
    }
    if (isDownloadingCSV) return

    try {
      setIsDownloadingCSV(true)

      if (!matrix) {
        alert('No task generation data found. Please generate tasks first.')
        return
      }

      // Check if we're still polling (tasks not ready)
      if (isPolling || (jobStatus && jobStatus.status !== 'completed')) {
        alert('Tasks are still being generated. Please wait for completion before downloading CSV.')
        return
      }

      // Handle both full response format and cached preview format
      let tasks = matrix.tasks
      let metadata = matrix.metadata

      const matrixTaskKeys = matrix.tasks && typeof matrix.tasks === 'object'
        ? Object.keys(matrix.tasks).filter((key) => /^\d+$/.test(key))
        : []
      const expectedRespondents = Number(matrix?.metadata?.number_of_respondents || 0)
      const hasOnlyPreviewTasks = Boolean(
        matrix?.metadata?.preview_only === true ||
        (matrix.preview_tasks && !matrix.tasks) ||
        (expectedRespondents > 0 && matrixTaskKeys.length < expectedRespondents)
      )

      // Step 7 deliberately keeps only one respondent in memory. Fetch the
      // complete matrix only when the user explicitly asks for the CSV.
      if (hasOnlyPreviewTasks) {
        console.log('[CSV] Preview matrix detected; loading complete task data on demand')

        let fullTaskData: any = null
        if (matrix?.job_id) {
          try {
            fullTaskData = await getTaskGenerationResult(String(matrix.job_id), { previewOnly: false })
          } catch (error) {
            console.warn('[CSV] Completed job result is unavailable; falling back to study data:', error)
          }
        }

        // Completed jobs are cleaned up periodically, so cached previews fall
        // back to the study endpoint using the persisted study id.
        const studyIdRaw = localStorage.getItem('cs_study_id')
        if (!fullTaskData?.tasks && studyIdRaw) {
          // Parse studyId if it was JSON-stringified, otherwise use raw
          let parsedStudyId: any = studyIdRaw
          try { parsedStudyId = JSON.parse(studyIdRaw) } catch { }

          try {
            console.log('[CSV] Attempting to fetch full study data for CSV generation, id=', parsedStudyId)
            const { getStudyDetails } = await import('@/lib/api/StudyAPI')
            fullTaskData = await getStudyDetails(parsedStudyId)
          } catch (error) {
            console.warn('[CSV] Failed to fetch full study data:', error)
          }
        }

        if (!fullTaskData?.tasks) {
          alert('The complete task matrix could not be loaded. Please try again. No incomplete CSV was downloaded.')
          return
        }

        console.log('[CSV] Complete matrix loaded with', Object.keys(fullTaskData.tasks).length, 'respondents')
        tasks = fullTaskData.tasks
        metadata = {
          ...(fullTaskData.metadata || fullTaskData),
          study_type: fullTaskData.study_type || fullTaskData.metadata?.study_type,
        }
      }



      if (!tasks) {
        alert('Invalid task generation data format.')
        return
      }

      // Get study type from metadata or determine from localStorage
      let studyType = 'grid' // default
      if (metadata && metadata.study_type) {
        studyType = metadata.study_type
      } else {
        // Fallback: determine from localStorage
        const step2Data = localStorage.getItem('cs_step2')
        if (step2Data) {
          const step2 = JSON.parse(step2Data)
          studyType = step2.type || 'grid'
        }
      }

      // Auto-detect text if defaulted to grid but text data exists and grid data doesn't
      if (studyType === 'grid') {
        const hasGrid = localStorage.getItem('cs_step5_grid')
        const hasText = localStorage.getItem('cs_step5_text')
        if ((!hasGrid || hasGrid === '[]') && hasText && hasText !== '[]') {
          console.log('[CSV] Auto-detected text study based on localStorage data')
          studyType = 'text'
        }
      }

      console.log('[CSV] Study type detected:', studyType)
      console.log('[CSV] Tasks keys:', Object.keys(tasks))
      console.log('[CSV] First task sample:', tasks[Object.keys(tasks)[0]]?.[0])
      let elementColumns: string[] = []
      let elementKeyMapping: { [key: string]: string } = {}
      // For hybrid: column → apiKey (avoids overwrite when grid/text share category names)
      let elementColumnToApiKey: { [col: string]: string } = {}

      if (studyType === 'grid' || studyType === 'video') {
        // For grid and video studies, try to get element names from localStorage first
        const gridData = localStorage.getItem(studyType === 'video' ? 'cs_step5_video' : 'cs_step5_grid')
        console.log('[CSV] Grid data from localStorage:', gridData)
        if (gridData) {
          try {
            const categories = JSON.parse(gridData)
            console.log('[CSV] Parsed grid categories:', categories)

            // Build columns with proper names and category order
            elementColumns = []
            elementKeyMapping = {}

            categories.forEach((category: any, catIdx: number) => {
              if (category.elements && Array.isArray(category.elements)) {
                category.elements.forEach((element: any, elIdx: number) => {
                  const categoryName = category.title || `Category_${catIdx + 1}`
                  const elementName = element.name || `Element_${elIdx + 1}`
                  const columnName = `${categoryName}-${elementName}`
                  elementColumns.push(columnName)

                  // Map the API response key to our column name
                  const apiKey = `${categoryName}_${elIdx + 1}`
                  elementKeyMapping[apiKey] = columnName

                  console.log('[CSV] Added grid column:', columnName, 'from category:', categoryName, 'element:', elementName)
                  console.log('[CSV] Mapped API key:', apiKey, 'to column:', columnName)
                })
              }
            })

            console.log('[CSV] Grid element columns:', elementColumns)
            console.log('[CSV] Grid element key mapping:', elementKeyMapping)
          } catch (e) {
            console.warn('[CSV] Failed to parse grid data from localStorage:', e)
          }
        }

        // If no columns from localStorage, try to get them from task data
        if (elementColumns.length === 0 && Object.keys(tasks).length > 0) {
          console.log('[CSV] No grid columns found, falling back to task data')
          const firstTask = tasks[Object.keys(tasks)[0]][0]

          if (firstTask && firstTask.elements_shown) {
            const elementKeys = Object.keys(firstTask.elements_shown).filter(key =>
              !key.includes('_content')
            )

            // Use the keys directly as column names
            elementColumns = elementKeys.sort()
            elementKeyMapping = {}
            elementColumns.forEach(key => {
              elementKeyMapping[key] = key
            })
          }
        }
      } else if (studyType === 'layer' || studyType === 'layer_v2') {
        // For layer studies, get layer names with image names
        const layerData = localStorage.getItem('cs_step5_layer')
        console.log('[CSV] Layer data from localStorage:', layerData)
        if (layerData) {
          const layers = JSON.parse(layerData)
          console.log('[CSV] Parsed layers:', layers)
          elementColumns = []
          elementKeyMapping = {}
          layers.forEach((layer: any) => {
            layer.images.forEach((img: any, index: number) => {
              const imageName = img.name || img.filename || `image_${index + 1}`
              const columnName = `${layer.name}-${imageName}`
              elementColumns.push(columnName)

              // Map the API response key (categoryname_1, categoryname_2, etc.) to our desired column name
              const apiKey = `${layer.name}_${index + 1}`
              elementKeyMapping[apiKey] = columnName

              console.log('[CSV] Added layer column:', columnName, 'from layer:', layer.name, 'image:', imageName)
              console.log('[CSV] Mapped API key:', apiKey, 'to column:', columnName)
            })
          })
          console.log('[CSV] Layer element columns:', elementColumns)
          console.log('[CSV] Layer element key mapping:', elementKeyMapping)
        }

        // If no columns from localStorage, try to get them from task data
        if (elementColumns.length === 0 && Object.keys(tasks).length > 0) {
          console.log('[CSV] No layer columns found, falling back to task data')
          const firstTask = tasks[Object.keys(tasks)[0]][0]
          if (firstTask && firstTask.elements_shown) {
            const elementKeys = Object.keys(firstTask.elements_shown).filter(key =>
              !key.includes('_content')
            )
            elementColumns = elementKeys.sort()
            elementKeyMapping = {}
            elementColumns.forEach(key => {
              elementKeyMapping[key] = key
            })
          }
        }
      } else if (studyType === 'text') {
        // For text studies, use statement content as column headers
        const textData = localStorage.getItem('cs_step5_text')
        console.log('[CSV] Text data from localStorage:', textData)
        if (textData) {
          try {
            const categories = JSON.parse(textData)
            console.log('[CSV] Parsed text categories:', categories)

            // Build columns using statement content (element.name contains the statement)
            elementColumns = []
            elementKeyMapping = {}

            categories.forEach((category: any, catIdx: number) => {
              if (category.elements && Array.isArray(category.elements)) {
                category.elements.forEach((element: any, elIdx: number) => {
                  const categoryName = category.title || `Category_${catIdx + 1}`
                  const statementContent = element.name || `Statement_${elIdx + 1}`
                  // Use category name and statement content as the column name (matching grid format)
                  const columnName = `${categoryName}-${statementContent}`
                  elementColumns.push(columnName)

                  // Map the API response key to our column name
                  const apiKey = `${categoryName}_${elIdx + 1}`
                  elementKeyMapping[apiKey] = columnName

                  console.log('[CSV] Added text column:', columnName, 'from category:', categoryName)
                  console.log('[CSV] Mapped API key:', apiKey, 'to column:', columnName)
                })
              }
            })

            console.log('[CSV] Text element columns:', elementColumns)
            console.log('[CSV] Text element key mapping:', elementKeyMapping)
          } catch (e) {
            console.warn('[CSV] Failed to parse text data from localStorage:', e)
          }
        }

        // If no columns from localStorage, try to get them from task data
        if (elementColumns.length === 0 && Object.keys(tasks).length > 0) {
          console.log('[CSV] No text columns found, falling back to task data')
          const firstTask = tasks[Object.keys(tasks)[0]][0]
          if (firstTask && firstTask.elements_shown) {
            const elementKeys = Object.keys(firstTask.elements_shown).filter(key =>
              !key.includes('_content')
            )
            elementColumns = elementKeys.sort()
            elementKeyMapping = {}
            elementColumns.forEach(key => {
              elementKeyMapping[key] = key
            })
          }
        }
      } else if (studyType === 'hybrid') {
        const hybridGridData = localStorage.getItem('cs_step5_hybrid_grid')
        const hybridTextData = localStorage.getItem('cs_step5_hybrid_text')
        const phaseOrderRaw = localStorage.getItem('cs_step5_hybrid_phase_order')
        let phaseOrder: ("grid" | "text")[] = ["grid", "text"]
        if (phaseOrderRaw) {
          try {
            const parsed = JSON.parse(phaseOrderRaw)
            const isMixValue = parsed === 'mix' || (Array.isArray(parsed) && parsed.length === 1 && parsed[0] === 'mix')
            phaseOrder = isMixValue ? ['grid', 'text'] : parsed
          } catch { }
        }

        elementColumns = []
        elementKeyMapping = {}
        elementColumnToApiKey = {}

        phaseOrder.forEach(phase => {
          if (phase === 'grid' && hybridGridData) {
            try {
              const categories = JSON.parse(hybridGridData)
              categories.forEach((category: any, catIdx: number) => {
                if (category.elements && Array.isArray(category.elements)) {
                  category.elements.forEach((element: any, elIdx: number) => {
                    const categoryName = category.title || `Category_${catIdx + 1}`
                    const elementName = element.name || `Element_${elIdx + 1}`
                    const columnName = `Grid: ${categoryName}-${elementName}`
                    const apiKey = `${categoryName}_${elIdx + 1}`
                    elementColumns.push(columnName)
                    elementKeyMapping[apiKey] = columnName
                    elementColumnToApiKey[columnName] = apiKey
                  })
                }
              })
            } catch (e) {
              console.warn('[CSV] Failed to parse hybrid grid data:', e)
            }
          } else if (phase === 'text' && hybridTextData) {
            try {
              const categories = JSON.parse(hybridTextData)
              categories.forEach((category: any, catIdx: number) => {
                if (category.elements && Array.isArray(category.elements)) {
                  category.elements.forEach((element: any, elIdx: number) => {
                    const categoryName = category.title || `Category_${catIdx + 1}`
                    const statementContent = element.name || `Statement_${elIdx + 1}`
                    const columnName = `Text: ${categoryName}-${statementContent}`
                    const apiKey = `${categoryName}_${elIdx + 1}`
                    elementColumns.push(columnName)
                    elementKeyMapping[apiKey] = columnName
                    elementColumnToApiKey[columnName] = apiKey
                  })
                }
              })
            } catch (e) {
              console.warn('[CSV] Failed to parse hybrid text data:', e)
            }
          }
        })
      }

      console.log('[CSV] Element columns found:', elementColumns.length, elementColumns)

      // Force debug: if no columns, try to get them from any task BEFORE generating CSV
      if (elementColumns.length === 0) {

        for (const respondentId of Object.keys(tasks)) {
          const respondentTasks = tasks[respondentId]
          if (respondentTasks && respondentTasks.length > 0) {
            const firstTask = respondentTasks[0]
            if (firstTask && firstTask.elements_shown) {
              const elementKeys = Object.keys(firstTask.elements_shown).filter(key =>
                !key.includes('_content')
              )

              if (elementKeys.length > 0) {
                // Try to get element names from localStorage first
                const gridData = localStorage.getItem(studyType === 'video' ? 'cs_step5_video' : 'cs_step5_grid')
                if (gridData) {
                  try {
                    const categories = JSON.parse(gridData)


                    // Build columns with proper names and category order
                    elementColumns = []
                    elementKeyMapping = {}

                    categories.forEach((category: any, catIdx: number) => {
                      if (category.elements && Array.isArray(category.elements)) {
                        category.elements.forEach((element: any, elIdx: number) => {
                          const categoryName = category.title || `Category_${catIdx + 1}`
                          const elementName = element.name || `Element_${elIdx + 1}`
                          const columnName = `${categoryName}_${elementName}`
                          elementColumns.push(columnName)

                          // Map the API response key to our column name
                          const apiKey = `${categoryName}_${elIdx + 1}`
                          elementKeyMapping[apiKey] = columnName
                        })
                      }
                    })


                  } catch (e) {
                    console.warn('[CSV] Failed to parse grid data in fallback:', e)
                    // Try text data
                    const textData = localStorage.getItem('cs_step5_text')
                    if (textData) {
                      try {
                        const categories = JSON.parse(textData)
                        elementColumns = []
                        elementKeyMapping = {}
                        categories.forEach((category: any, catIdx: number) => {
                          if (category.elements && Array.isArray(category.elements)) {
                            category.elements.forEach((element: any, elIdx: number) => {
                              const categoryName = category.title || `Category_${catIdx + 1}`
                              const statementContent = element.name || `Statement_${elIdx + 1}`
                              const columnName = statementContent
                              elementColumns.push(columnName)
                              const apiKey = `${categoryName}_${elIdx + 1}`
                              elementKeyMapping[apiKey] = columnName
                            })
                          }
                        })
                      } catch (e2) {
                        console.warn('[CSV] Failed to parse text data in fallback:', e2)
                        elementColumns = elementKeys.sort()
                        elementKeyMapping = {}
                        elementColumns.forEach(key => {
                          elementKeyMapping[key] = key
                        })
                      }
                    } else {
                      elementColumns = elementKeys.sort()
                      elementKeyMapping = {}
                      elementColumns.forEach(key => {
                        elementKeyMapping[key] = key
                      })
                    }
                  }
                } else {
                  // Fallback to using task keys directly
                  elementColumns = elementKeys.sort()
                  elementKeyMapping = {}
                  elementColumns.forEach(key => {
                    elementKeyMapping[key] = key
                  })
                }

                break
              }
            }
          }
        }
      }



      // Limit to respondent count from audience segmentation (Step 6)
      const step6Data = (() => {
        try {
          const raw = localStorage.getItem('cs_step6')
          return raw ? JSON.parse(raw) : {}
        } catch { return {} }
      })()
      const metadataRespondents = metadata?.number_of_respondents
      const targetRespondentCount = typeof metadataRespondents === 'number' && metadataRespondents > 0
        ? metadataRespondents
        : typeof step6Data?.respondents === 'number' && step6Data.respondents > 0
          ? step6Data.respondents
          : null
      const respondentKeys = Object.keys(tasks).sort((a, b) => Number(a) - Number(b))
      const respondentKeysToInclude = targetRespondentCount != null
        ? respondentKeys.slice(0, targetRespondentCount)
        : respondentKeys

      // Generate CSV content
      const csvRows: string[] = []

      // Add header row
      const headers = ['Responder', 'Task', ...elementColumns]
      csvRows.push(headers.map(escapeCsvVal).join(','))

      // Add data rows — only for respondents up to audience segmentation count
      respondentKeysToInclude.forEach(respondentId => {
        const respondentTasks = tasks[respondentId]
        respondentTasks.forEach((task: any, taskIndex: number) => {
          const taskPhase = task?.task_type ?? task?.phase_type
          const row = [
            parseInt(respondentId),
            taskIndex + 1,
            ...elementColumns.map(col => {
              if (studyType === 'hybrid' && taskPhase) {
                const isGridCol = col.startsWith('Grid: ')
                const isTextCol = col.startsWith('Text: ')
                if (isGridCol && taskPhase !== 'grid') return 0
                if (isTextCol && taskPhase !== 'text') return 0
              }
              const elementsShown = task?.elements_shown || {}
              const apiKey = elementColumnToApiKey[col] ?? Object.keys(elementKeyMapping).find(key => elementKeyMapping[key] === col) ?? col
              return elementsShown[apiKey] ?? elementsShown[col] ?? 0
            })
          ]
          csvRows.push(row.map(escapeCsvVal).join(','))
        })
      })

      // Create and download CSV
      const csvContent = csvRows.join('\n')

      // Get study title for filename
      let studyTitle = "study"
      try {
        const step1Raw = localStorage.getItem('cs_step1')
        if (step1Raw) {
          const step1 = JSON.parse(step1Raw)
          if (step1.title) {
            studyTitle = step1.title.trim().replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_]/g, '') || "study"
          }
        }
      } catch (err) {
        console.warn('[CSV] Failed to get study title for filename:', err)
      }

      // Add UTF-8 BOM (Byte Order Mark) to ensure proper encoding for non-ASCII characters (Tamil, etc.)
      const BOM = '\uFEFF'
      const blob = new Blob([BOM + csvContent], { type: 'text/csv;charset=utf-8;' })
      const link = document.createElement('a')
      const url = URL.createObjectURL(blob)
      link.setAttribute('href', url)
      link.setAttribute('download', `${studyTitle}_matrix.csv`)
      link.style.visibility = 'hidden'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
    } catch (error) {
      console.error('Error generating CSV:', error)
      alert('Error generating CSV file. Please try again.')
    } finally {
      setIsDownloadingCSV(false)
    }
  }


  return (
    <div>
      <div className="space-y-4">
        <h3 className="text-lg font-semibold text-gray-800">Task Matrix</h3>
        <p className="text-sm text-gray-600">Preview tasks generated for respondents.</p>
        {videoTasksNeedRegenerate && (
          <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            These tasks were built before the videos finished processing. Regenerate tasks so preview and participants play the fast version.
          </p>
        )}

        {matrix && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div className="rounded-lg border p-3 bg-white">
              <div className="text-xs text-gray-600">Total Tasks</div>
              <div className="text-xl font-semibold">{totalTasks}</div>
            </div>
            <div className="rounded-lg border p-3 bg-white">
              <div className="text-xs text-gray-600">Respondents</div>
              <div className="text-xl font-semibold">{numRespondents}</div>
            </div>
            <div className="rounded-lg border p-3 bg-white">
              <div className="text-xs text-gray-600">Tasks / Respondent</div>
              <div className="text-xl font-semibold">{tasksPerRespondent}</div>
            </div>
          </div>
        )}

        <div className="rounded-lg border bg-white p-4">
          <div className="text-sm font-semibold mb-2">
            {studyType === 'layer' ? 'Layer Study Algorithm Details' : studyType === 'text' ? 'Text Study Algorithm Details' : studyType === 'hybrid' ? 'Hybrid Study Algorithm Details' : studyType === 'video' ? 'Video Study Algorithm Details' : 'Grid Study Algorithm Details'}
          </div>
          <ul className="text-xs text-gray-600 list-disc pl-5 space-y-1">
            {studyType === 'layer' ? (
              <>
                <li>Layer combinations are algorithmically generated for optimal balance.</li>
                <li>Z-Index Stacking: Layers are rendered with proper depth ordering.</li>
                <li>Exposure Balancing: Each layer appears with comparable exposure across tasks.</li>
                <li>Visual Layering: Multiple layers can be visible simultaneously with proper stacking.</li>
              </>
            ) : (
              <>
                <li>Matrix is algorithmically generated for optimal balance.</li>
                <li>Exposure Balancing: Each {studyType === 'text' ? 'statement' : 'element'} appears with comparable exposure.</li>
                <li>Uniqueness: Ensures non-repetitive arrangements within capacity limits.</li>
              </>
            )}
          </ul>
        </div>

        <div className="rounded-lg border bg-white p-4">
          <div className="text-sm font-semibold">
            {studyType === 'layer' ? 'Layer Study Preview' : studyType === 'text' ? 'Statements Preview' : 'Elements Preview'}
          </div>
          {!matrix ? (
            <div className="flex items-center justify-center py-10 sm:py-14 md:py-16 min-h-[220px] sm:min-h-[260px] md:min-h-[300px]">
              <div className="text-center space-y-3 max-w-md mx-auto px-4">
                {(pollingError || jobStatus?.status === 'failed') && !isGenerating && !isPolling ? (
                  <div className="space-y-4">
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-100 text-red-600 text-xl font-bold">
                      !
                    </div>
                    <div>
                      <div className="text-base font-semibold text-gray-900">Task generation failed</div>
                      <p className="mt-2 text-sm text-gray-600">
                        {getTaskGenerationFailureSuggestion(pollingError || jobStatus?.error || jobStatus?.message || '')}
                      </p>
                      {(pollingError || jobStatus?.error) && (
                        <p className="mt-2 text-xs text-gray-500 break-words">
                          {pollingError || jobStatus?.error}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                      <Button
                        onClick={() => { handleRetryTaskGeneration().catch(console.error) }}
                        disabled={isReadOnly}
                      >
                        Retry
                      </Button>
                      {isTaskGenerationCapacityError(pollingError || jobStatus?.error || '') && (
                        <Button
                          variant="outline"
                          onClick={handleGoToStudyStructure}
                          disabled={isReadOnly}
                        >
                          Edit Study Structure
                        </Button>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    {(isGenerating || (isPolling && jobStatus && jobStatus.status !== 'completed' && jobStatus.status !== 'failed')) && (
                      <div className="mx-auto max-w-md rounded-xl border border-blue-100 bg-blue-50/60 px-4 py-4 text-left">
                        <div className="flex items-start gap-3">
                          <Mail className="mt-0.5 h-5 w-5 shrink-0 text-[#2674BA]" aria-hidden />
                          <div className="space-y-1">
                            <p className="text-sm font-semibold text-gray-900">Generating in the background</p>
                            <p className="text-sm text-gray-600">
                              You&apos;ll receive an email when your tasks are ready. You can leave this page safely.
                            </p>
                          </div>
                        </div>
                      </div>
                    )}

                    {jobStatus && jobStatus.status !== 'completed' && jobStatus.status !== 'failed' && (
                      <div className="text-sm text-gray-600 font-medium">
                        {isTaskGenerationSaving(jobStatus) ? SAVING_TASKS_MESSAGE : jobStatus.status}
                        {typeof jobStatus.progress === 'number' ? ` • ${Math.round(jobStatus.progress)}%` : ''}
                      </div>
                    )}

                    {(isGenerating || (isPolling && jobStatus && jobStatus.status !== 'completed' && jobStatus.status !== 'failed')) && (
                      <div className="space-y-2">
                        <div className="inline-flex items-center gap-2 text-sm text-gray-600">
                          <span className="animate-spin rounded-full h-4 w-4 border-b-2 border-gray-400"></span>
                          {isTaskGenerationSaving(jobStatus) ? SAVING_TASKS_MESSAGE : (isPolling ? 'Generating your task' : 'Generating...')}
                        </div>

                        {jobStatus && jobStatus.progress !== undefined && jobStatus.progress >= 0 && jobStatus.status === 'processing' && isPolling && (
                          <div className="w-full max-w-xs mx-auto">
                            <div className="w-full bg-gray-200 rounded-full h-2">
                              <div
                                className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                                style={{ width: `${Math.round(jobStatus.progress)}%` }}
                              ></div>
                            </div>
                          </div>
                        )}
                        <div className="pt-2">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => { void handleCancelGeneration() }}
                            disabled={isReadOnly || cancellingGeneration}
                          >
                            {cancellingGeneration ? "Cancelling..." : "Cancel generation"}
                          </Button>
                          <p className="mt-2 text-xs text-gray-500">
                            This run is discarded. Generate again starts from 0%.
                          </p>
                        </div>
                      </div>
                    )}
                    {!isGenerating && !isPolling && generationNotice && (
                      <div className="space-y-3">
                        <p className="text-sm text-gray-700">{generationNotice}</p>
                        <Button
                          type="button"
                          onClick={() => {
                            setGenerationNotice(null)
                            void generateNow()
                          }}
                          disabled={isReadOnly}
                        >
                          Generate tasks
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              {respondentBuckets.slice(0, 1).map((tasks, rIdx) => (
                <div key={rIdx}>
                  <div className="text-sm font-medium text-gray-700 mb-2">Respondent {rIdx + 1} - All Tasks</div>
                  <div className="max-h-[600px] overflow-y-auto space-y-4 pr-2">
                    {(Array.isArray(tasks) ? tasks : []).map((task: any, tIdx: number) => {
                      if (studyType === 'layer') {
                        // Handle layer study - extract visible layers with z-index
                        const elementsShown = task?.elements_shown || {}
                        const elementsContent = task?.elements_shown_content || {}

                        // Get all visible layer elements with their z-index
                        const visibleLayers: Array<{ url: string, z_index: number, layer_name: string }> = []

                        Object.keys(elementsShown).forEach((key) => {
                          if (elementsShown[key] === 1 && elementsContent[key]) {
                            const content = elementsContent[key]
                            if (content.url && typeof content.z_index === 'number') {
                              visibleLayers.push({
                                url: content.url,
                                z_index: content.z_index,
                                layer_name: content.layer_name || key
                              })
                            }
                          }
                        })

                        // Optional background from Step 5 (render behind all layers)
                        let backgroundUrl: string | null = null
                        try {
                          const bgRaw = localStorage.getItem('cs_step5_layer_background')
                          if (bgRaw) {
                            const bg = JSON.parse(bgRaw)
                            backgroundUrl = bg?.secureUrl || bg?.previewUrl || null
                          }
                        } catch { }

                        // Sort by z-index (ascending - lower z-index renders first/behind)
                        visibleLayers.sort((a, b) => a.z_index - b.z_index)



                        return (
                          <div key={tIdx} className="border rounded-lg overflow-hidden">
                            <div className="bg-slate-50 px-4 py-2 text-xs text-gray-600 flex items-center justify-between">
                              <div>Task {(typeof task?.task_index === 'number') ? task.task_index + 1 : tIdx + 1}</div>
                              {/* <div className="text-gray-400">{task?.task_id}</div> */}
                            </div>
                            <div className="relative bg-gray-100 min-h-[300px] overflow-hidden">
                              {visibleLayers.length > 0 ? (
                                <div ref={previewContainerRef} className="relative w-full h-[300px]">
                                  {backgroundUrl && (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img
                                      ref={bgImgRef}
                                      src={backgroundUrl}
                                      alt="Background"
                                      className="absolute inset-0 w-full h-full object-contain"
                                      style={{
                                        zIndex: 0,
                                        position: 'absolute',
                                        top: 0,
                                        left: 0,
                                        width: '100%',
                                        height: '100%'
                                      }}
                                      onLoad={() => {
                                        requestAnimationFrame(() => measurePreviewLayout())
                                      }}
                                      onError={(e) => { e.currentTarget.style.display = 'none' }}
                                    />
                                  )}
                                  {/* Overlay to anchor transforms to background fit box (or virtual box if no background) */}
                                  {(() => {
                                    if (backgroundUrl) {
                                      const fallbackW = previewContainerRef.current?.offsetWidth || containerSize.width || 0
                                      const fallbackH = previewContainerRef.current?.offsetHeight || containerSize.height || 0
                                      const efw = bgFit.width || fallbackW
                                      const efh = bgFit.height || fallbackH
                                      if (!efw || !efh) return null
                                      const efl = bgFit.width ? bgFit.left : 0
                                      const eft = bgFit.width ? bgFit.top : 0
                                      const bgFitKeySafe = `${efl}-${eft}-${efw}-${efh}-${tIdx}`
                                      return (
                                        <div className="absolute overflow-hidden isolate" style={{ left: efl, top: eft, width: efw, height: efh, zIndex: 1 }} key={bgFitKeySafe}>
                                          {visibleLayers.map((layer, layerIdx) => {
                                            const raw = layerTransformsByName[layer.layer_name] || { x: 0, y: 0, width: 100, height: 100 }
                                            const widthPct = Math.max(1, Math.min(100, raw.width))
                                            const heightPct = Math.max(1, Math.min(100, raw.height))
                                            const leftPct = Math.max(0, Math.min(100 - widthPct, raw.x))
                                            const topPct = Math.max(0, Math.min(100 - heightPct, raw.y))
                                            return (
                                              // eslint-disable-next-line @next/next/no-img-element
                                              <img key={layerIdx} src={layer.url} alt={layer.layer_name} className="absolute object-contain" style={{ zIndex: (typeof layer.z_index === 'number' ? layer.z_index : 0), position: 'absolute', top: `${topPct}%`, left: `${leftPct}%`, width: `${widthPct}%`, height: `${heightPct}%` }} />
                                            )
                                          })}
                                        </div>
                                      )
                                    }
                                    // Virtual centered aspect box (no background)
                                    const aspectClass = previewAspect === 'landscape' ? 'aspect-[4/3]' : previewAspect === 'square' ? 'aspect-square' : 'aspect-[3/4]'
                                    const keySafe = `${aspectClass}-${tIdx}`
                                    return (
                                      <div className="absolute inset-0 flex items-center justify-center" key={keySafe}>
                                        <div className={`relative ${aspectClass} h-full w-auto max-w-full max-h-full`}>
                                          {visibleLayers.map((layer, layerIdx) => {
                                            const raw = layerTransformsByName[layer.layer_name] || { x: 0, y: 0, width: 100, height: 100 }
                                            const widthPct = Math.max(1, Math.min(100, raw.width))
                                            const heightPct = Math.max(1, Math.min(100, raw.height))
                                            const leftPct = Math.max(0, Math.min(100 - widthPct, raw.x))
                                            const topPct = Math.max(0, Math.min(100 - heightPct, raw.y))
                                            return (
                                              // eslint-disable-next-line @next/next/no-img-element
                                              <img key={layerIdx} src={layer.url} alt={layer.layer_name} className="absolute object-contain" style={{ zIndex: (typeof layer.z_index === 'number' ? layer.z_index : 0), position: 'absolute', top: `${topPct}%`, left: `${leftPct}%`, width: `${widthPct}%`, height: `${heightPct}%` }} />
                                            )
                                          })}
                                        </div>
                                      </div>
                                    )
                                  })()}
                                </div>
                              ) : (
                                <div className="flex items-center justify-center h-[300px] text-xs text-gray-400">
                                  No visible layers
                                </div>
                              )}
                            </div>
                          </div>
                        )
                      } else {
                        // Handle grid/text study - updated for category-based format
                        const shown = task?.elements_shown || {}
                        const shownContent = task?.elements_shown_content || {}


                        const urls: string[] = []
                        const textStatements: string[] = []

                        // New category-based format: extract URLs or text from elements_shown_content
                        Object.keys(shown).forEach((key) => {
                          if (shown[key] === 1 && shownContent[key]) {
                            const content = shownContent[key]
                            // Check if this is text content (element_type === 'text')
                            if (content.element_type === 'text' && content.content) {
                              textStatements.push(content.content)
                            } else if (content.content && typeof content.content === 'string' && content.content.startsWith('http')) {
                              urls.push(content.content)
                            }
                          }
                        })

                        // Fallback: Try different ways to extract URLs based on API response structure
                        if (urls.length === 0 && textStatements.length === 0) {
                          Object.keys(shown).forEach((k) => {
                            if (k.endsWith('_content') && shown[k]) {
                              if (typeof shown[k] === 'string' && shown[k].startsWith('http')) {
                                urls.push(shown[k])
                              }
                            }
                          })
                        }

                        // If no URLs found with _content pattern, try direct URL fields
                        if (urls.length === 0 && textStatements.length === 0) {
                          Object.keys(shown).forEach((k) => {
                            if (k.includes('url') && shown[k] && typeof shown[k] === 'string' && shown[k].startsWith('http')) {
                              urls.push(shown[k])
                            }
                          })
                        }

                        // If still no URLs, try to get from elements array if it exists
                        if (urls.length === 0 && textStatements.length === 0 && task?.elements) {
                          task.elements.forEach((element: any) => {
                            if (element.element_type === 'text' && element.content) {
                              textStatements.push(element.content)
                            } else if (element.content && typeof element.content === 'string' && element.content.startsWith('http')) {
                              urls.push(element.content)
                            }
                          })
                        }

                        // If still no URLs, try to extract from any field that looks like a URL
                        if (urls.length === 0 && textStatements.length === 0) {
                          const extractUrlsFromObject = (obj: any): string[] => {
                            const found: string[] = []
                            if (typeof obj === 'object' && obj !== null) {
                              Object.values(obj).forEach((value: any) => {
                                if (typeof value === 'string' && value.startsWith('http')) {
                                  found.push(value)
                                } else if (typeof value === 'object' && value !== null) {
                                  found.push(...extractUrlsFromObject(value))
                                }
                              })
                            }
                            return found
                          }
                          urls.push(...extractUrlsFromObject(task))
                        }

                        // Check if this is a text study
                        const isTextStudy = textStatements.length > 0 || studyType === 'text'

                        if (studyType === 'video') {
                          return (
                            <div key={tIdx} className="overflow-hidden rounded-lg border">
                              <div className="flex items-center justify-between bg-slate-50 px-4 py-2 text-xs text-gray-600">
                                <div>Task {(typeof task?.task_index === 'number') ? task.task_index + 1 : tIdx + 1}</div>
                                <div>{urls.length} {urls.length === 1 ? 'video' : 'videos'}</div>
                              </div>
                              <VideoTaskPreview urls={urls} />
                            </div>
                          )
                        }

                        if (isTextStudy && textStatements.length > 0) {
                          // Render text study preview with vertical statement layout
                          return (
                            <div key={tIdx} className="border rounded-lg overflow-hidden">
                              <div className="bg-slate-50 px-4 py-2 text-xs text-gray-600 flex items-center justify-between">
                                <div>
                                  Task {(typeof task?.task_index === 'number') ? task.task_index + 1 : tIdx + 1}
                                  {/* {studyType === 'hybrid' && (
                                    <span className="ml-2 px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded text-[10px] font-bold uppercase tracking-wider">
                                      Statement Phase
                                    </span>
                                  )} */}
                                </div>
                              </div>
                              <div className="p-4 space-y-3">
                                {textStatements.map((statement, i) => (
                                  <div
                                    key={i}
                                    className="px-4 py-3 bg-white border border-gray-200 rounded-lg text-sm text-gray-800 break-words shadow-sm hover:shadow-md transition-shadow duration-200"
                                    style={{
                                      minHeight: '40px',
                                      display: 'flex',
                                      alignItems: 'center'
                                    }}
                                  >
                                    {statement}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )
                        }

                        // Original image grid layout for grid studies

                        // Determine elements per task dynamically, fallback to all urls
                        const maxPerTask = typeof elementsPerTask === 'number' && elementsPerTask > 0 ? elementsPerTask : urls.length
                        const show = urls.slice(0, maxPerTask)

                        // Layout logic based on number of elements (matching participate flow)
                        let gridClass, containerClass
                        if (show.length === 1) {
                          // 1 element: centered
                          gridClass = 'grid-cols-1'
                          containerClass = 'flex justify-center'
                        } else if (show.length === 2) {
                          // 2 elements: side by side in middle
                          gridClass = 'grid-cols-2'
                          containerClass = 'flex justify-center'
                        } else if (show.length === 3) {
                          // 3 elements: 2 up, 1 down (centered) - special layout
                          gridClass = 'grid-cols-2'
                          containerClass = 'flex justify-center'
                        } else if (show.length === 4) {
                          // 4 elements: 2 up, 2 down
                          gridClass = 'grid-cols-2'
                          containerClass = 'flex justify-center'
                        } else {
                          // More than 4: fallback to grid
                          gridClass = 'grid-cols-2'
                          containerClass = 'flex justify-center'
                        }

                        return (
                          <div key={tIdx} className="border rounded-lg overflow-hidden">
                            <div className="bg-slate-50 px-4 py-2 text-xs text-gray-600 flex items-center justify-between">
                              <div>
                                Task {(typeof task?.task_index === 'number') ? task.task_index + 1 : tIdx + 1}
                                {/* {studyType === 'hybrid' && (
                                  <span className="ml-2 px-1.5 py-0.5 bg-indigo-100 text-indigo-700 rounded text-[10px] font-bold uppercase tracking-wider">
                                    Image Phase
                                  </span>
                                )} */}
                              </div>
                              {/* <div className="text-gray-400">{task?.task_id}</div> */}
                            </div>
                            <div className={`${containerClass} p-4`}>
                              {show.length === 3 ? (
                                // Special layout for 3 elements: all same size
                                <div className="grid grid-cols-2 gap-3 max-w-md">
                                  {/* First two elements in top row */}
                                  {show.slice(0, 2).map((url, i) => (
                                    <div key={i} className="aspect-square flex items-center justify-center">
                                      {/* eslint-disable-next-line @next/next/no-img-element */}
                                      <img
                                        src={url}
                                        alt={`element-${i + 1}`}
                                        className="w-full h-full object-contain"
                                      />
                                    </div>
                                  ))}
                                  {/* Third element - same size as others, centered */}
                                  <div className="col-span-2 flex justify-center">
                                    <div className="aspect-square flex items-center justify-center" style={{ width: 'calc(50% - 0.375rem)' }}>
                                      {/* eslint-disable-next-line @next/next/no-img-element */}
                                      <img
                                        src={show[2]}
                                        alt="element-3"
                                        className="w-full h-full object-contain"
                                      />
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                // Standard grid layout for other cases
                                <div className={`grid ${gridClass} gap-3 max-w-md`}>
                                  {show.map((url, i) => (
                                    <div key={i} className="aspect-square flex items-center justify-center">
                                      {/* eslint-disable-next-line @next/next/no-img-element */}
                                      <img
                                        src={url}
                                        alt={`element-${i + 1}`}
                                        className="w-full h-full object-contain "
                                      />
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        )
                      }
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border bg-white p-4">
          <div className="text-sm font-semibold mb-3">Matrix Actions</div>
          {generationNotice && (
            <p className="mb-3 text-sm text-gray-700">{generationNotice}</p>
          )}
          <div className="flex flex-wrap gap-3 justify-start">
            {(isGenerating || isPolling) && (
              <Button
                type="button"
                variant="outline"
                onClick={() => { void handleCancelGeneration() }}
                disabled={isReadOnly || cancellingGeneration}
              >
                {cancellingGeneration ? "Cancelling..." : "Cancel generation"}
              </Button>
            )}
            <Button
              onClick={handleRegenerateTasks}
              variant="outline"
              className="flex-shrink-0"
              disabled={isGenerating || isPolling || isReadOnly}
            >
              {isGenerating ? "Regenerating..." : "Regenerate Tasks"}
            </Button>
            <Button
              variant="outline"
              onClick={() => setIsStatsOpen(true)}
              className="flex-shrink-0"
              disabled={isGenerating || isPolling}
            >
              View Matrix Statistics
            </Button>
            <Button
              variant="outline"
              onClick={() => downloadMatrixCSV().catch(console.error)}
              className="flex-shrink-0"
              disabled={isGenerating || isPolling || isDownloadingCSV}
            >
              {isDownloadingCSV ? (
                <>
                  <span className="inline-block w-4 h-4 border-2 border-gray-600 border-t-transparent rounded-full animate-spin mr-2" />
                  Downloading...
                </>
              ) : (
                <>📥 Download Matrix CSV</>
              )}
            </Button>
          </div>
        </div>
      </div>

      {isStatsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/50" onClick={() => setIsStatsOpen(false)} />
          <div className="relative z-10 w-full max-w-2xl rounded-xl bg-white shadow-xl">
            <div className="flex items-center justify-between px-5 py-4 border-b">
              <div>
                <div className="text-base font-semibold text-gray-900">Matrix Statistics</div>
                <div className="text-xs text-gray-500">Overview of generated tasks and exposure</div>
              </div>
              <button className="text-gray-500 hover:text-gray-700" onClick={() => setIsStatsOpen(false)} aria-label="Close statistics">
                ✕
              </button>
            </div>
            <div className="px-5 py-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-4">
                <div className="rounded-lg border p-3 bg-white">
                  <div className="text-xs text-gray-600">Total Tasks</div>
                  <div className="text-xl font-semibold">{totalTasks}</div>
                </div>
                <div className="rounded-lg border p-3 bg-white">
                  <div className="text-xs text-gray-600">Respondents</div>
                  <div className="text-xl font-semibold">{numRespondents}</div>
                </div>
                <div className="rounded-lg border p-3 bg-white">
                  <div className="text-xs text-gray-600">Tasks / Respondent</div>
                  <div className="text-xl font-semibold">{tasksPerRespondent}</div>
                </div>
                {/* <div className="rounded-lg border p-3 bg-white">
                  <div className="text-xs text-gray-600">Elements / Task</div>
                  <div className="text-xl font-semibold">{elementsPerTask}</div>
                </div> */}
                {/* <div className="rounded-lg border p-3 bg-white">
                  <div className="text-xs text-gray-600">Avg Elements / Task (Preview)</div>
                  <div className="text-xl font-semibold">{avgElementsPerTaskPreview.toFixed(2)}</div>
                </div> */}
                {/* <div className="rounded-lg border p-3 bg-white">
                  <div className="text-xs text-gray-600">Unique Assets in Preview</div>
                  <div className="text-xl font-semibold">{uniqueAssetsInPreview}</div>
                </div> */}
                {/* <div className="rounded-lg border p-3 bg-white sm:col-span-2 lg:col-span-3">
                  <div className="text-xs text-gray-600">Estimated Total Element Views</div>
                  <div className="text-xl font-semibold">{estimatedTotalElementViews}</div>
                </div> */}
              </div>
              <div className="rounded-lg border bg-slate-50 p-3">
                <div className="text-xs text-gray-600 mb-2">Notes</div>
                <ul className="text-xs text-gray-600 list-disc pl-5 space-y-1">
                  <li>Preview shows data for the first respondent to optimize performance.</li>
                  <li>All totals come from metadata where available; otherwise they are derived.</li>
                  {studyType === 'layer' ? (
                    <li>Layer study: average count uses number of visible layers per task.</li>
                  ) : (
                    <li>Grid study: average count uses number of image URLs detected per task.</li>
                  )}
                </ul>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 px-5 py-4 border-t">
              <Button variant="outline" onClick={() => setIsStatsOpen(false)}>Close</Button>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 mt-10">
        <Button variant="outline" className="rounded-full cursor-pointer px-6 w-full sm:w-auto" onClick={onBack}>Back</Button>
        <Button
          className="rounded-full cursor-pointer px-6 bg-[rgba(38,116,186,1)] hover:bg-[rgba(38,116,186,0.9)] w-full sm:w-auto"
          onClick={() => {
            if (isReadOnly) {
              onNext()
              return
            }
            try {
              // Read study id robustly
              let studyId: string | null = null
              try {
                const raw = localStorage.getItem('cs_study_id')
                if (raw) {
                  try { studyId = JSON.parse(raw) } catch { studyId = raw }
                }
              } catch { }

              if (studyId) {
                // Fire-and-forget background PUT update to save last_step
                const payload: any = { last_step: lastStepNumber }
                import('@/lib/api/StudyAPI').then(({ putUpdateStudyAsync }) => {
                  putUpdateStudyAsync(String(studyId), payload)
                })
                console.log('[Step7] Scheduled background PUT update for last_step:', lastStepNumber)
              }
            } catch (err) {
              console.warn('[Step7] Failed to schedule background PUT update', err)
            }
            onNext()
          }}
          disabled={Boolean(!matrix) || isPolling || isGenerating || (jobStatus ? jobStatus.status !== 'completed' : false) || videoTasksNeedRegenerate}
        >
          {!matrix ? "Generate Tasks First" :
            videoTasksNeedRegenerate ? "Regenerate Tasks First" :
            isPolling || isGenerating ? 'Generating...' :
              (jobStatus && jobStatus.status !== 'completed') ? 'Tasks Not Ready' :
                'Save & Next'}
        </Button>
      </div>
    </div>
  )
}
