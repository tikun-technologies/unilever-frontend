"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import Image from "next/image"
import { ThumbsUp, ThumbsDown } from "lucide-react"
import { imageCacheManager } from "@/lib/utils/imageCacheManager"
import { VideoTaskExperience } from "@/components/participate/VideoTaskExperience"
import { prewarmVideoUrls } from "@/lib/utils/videoPrewarm"
import { getParticipateImageUrl } from "@/lib/utils/participateImageUrls"
import { checkIsSpecialCreator } from "@/lib/config/specialCreators"

// Routes remote images through the optimizing WebP proxy so preload cache keys
// match the <img src> exactly (same as live participate flow).
const getCachedUrl = (url: string | undefined): string => {
  if (!url) {
    return "/placeholder.svg"
  }

  return getParticipateImageUrl(url) || "/placeholder.svg"
}

const hasPreviewPostClassificationQuestions = () => {
  try {
    const raw = localStorage.getItem("cs_step6_optional_classification")
    const questions = raw ? JSON.parse(raw) as Array<{
      title?: string
      text?: string
      options?: Array<{ text?: string }>
    }> : []
    if (!Array.isArray(questions)) return false

    return questions.some((question) => {
      const title = String(question?.title || question?.text || "").trim()
      const validOptions = Array.isArray(question?.options)
        ? question.options.filter((option) => String(option?.text || "").trim().length > 0)
        : []
      return title.length > 0 && validOptions.length > 0
    })
  } catch {
    return false
  }
}

type Task = {
  id: string
  type?: "grid" | "layer" | "text" | "video"
  leftImageUrl?: string
  rightImageUrl?: string
  leftLabel?: string
  rightLabel?: string
  layeredImages?: Array<{ url: string; z: number; layer_name?: string | null; transform?: { x: number; y: number; width: number; height: number } }>
  gridUrls?: string[]
  compositeLayerUrl?: string
  _elements_shown?: Record<string, unknown>
  _elements_shown_content?: Record<string, unknown>
}

const isImageLikeUrl = (url: string | undefined): url is string =>
  typeof url === "string" &&
  (url.startsWith("http://") ||
    url.startsWith("https://") ||
    url.startsWith("/") ||
    url.startsWith("blob:") ||
    url.startsWith("data:image/"))

const collectTaskImageUrls = (task: Task | undefined, backgroundUrl?: string | null): string[] => {
  if (!task) return []
  if (task.type === "text" || task.type === "video") return []

  const urls: string[] = []
  if (backgroundUrl) urls.push(backgroundUrl)
  if (task.layeredImages) task.layeredImages.forEach((img) => { if (img?.url) urls.push(img.url) })
  if (task.gridUrls) urls.push(...task.gridUrls.filter(Boolean))
  if (task.leftImageUrl) urls.push(task.leftImageUrl)
  if (task.rightImageUrl) urls.push(task.rightImageUrl)

  return Array.from(
    new Set(
      urls
        .filter(isImageLikeUrl)
        .map((u) => getParticipateImageUrl(u))
        .filter(Boolean),
    ),
  )
}

function PreparingAssetsLoader() {
  return (
    <div className="fixed inset-0 z-50 bg-white flex items-center justify-center px-6">
      <div className="text-center">
        <div className="mx-auto mb-6 h-16 w-16 rounded-full border-4 border-[rgba(38,116,186,0.16)] border-t-[rgba(38,116,186,1)] animate-spin" />
        <h2 className="text-xl font-semibold text-gray-900">Preparing assets for your study</h2>
        <div className="mt-3 flex justify-center">
          <div className="flex gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[rgba(38,116,186,1)] animate-bounce [animation-delay:-0.2s]" />
            <span className="h-2 w-2 rounded-full bg-[rgba(38,116,186,1)] animate-bounce [animation-delay:-0.1s]" />
            <span className="h-2 w-2 rounded-full bg-[rgba(38,116,186,1)] animate-bounce" />
          </div>
        </div>
      </div>
    </div>
  )
}

export default function TasksPage() {
  const router = useRouter()

  const [tasks, setTasks] = useState<Task[]>([])
  const [isFetching, setIsFetching] = useState<boolean>(true)
  const [loadNote, setLoadNote] = useState("Loading tasks...")
  const [fetchError, setFetchError] = useState<string | null>(null)

  const [scaleLabels, setScaleLabels] = useState<{ left: string; right: string; middle: string }>({
    left: "",
    right: "",
    middle: "",
  })
  const [studyType, setStudyType] = useState<"grid" | "layer" | "text" | "hybrid" | "video" | undefined>(undefined)
  const [mainQuestion, setMainQuestion] = useState<string>("")
  const [backgroundUrl, setBackgroundUrl] = useState<string | null>(null)
  const [isSpecialCreator, setIsSpecialCreator] = useState(false)

  const hoverCountsRef = useRef<Record<number, number>>({})
  const clickCountsRef = useRef<Record<number, number>>({})
  const firstViewTimeRef = useRef<string | null>(null)
  const lastViewTimeRef = useRef<string | null>(null)

  // Background-fit overlay refs and state (mobile)
  const previewContainerRef = useRef<HTMLDivElement>(null)
  const bgImgRef = useRef<HTMLImageElement>(null)
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 })
  const [bgFit, setBgFit] = useState({ left: 0, top: 0, width: 0, height: 0 })
  const bgReadyRef = useRef(false)

  // Background-fit overlay refs and state (desktop)
  const previewContainerRefDesktop = useRef<HTMLDivElement>(null)
  const bgImgRefDesktop = useRef<HTMLImageElement>(null)
  const [containerSizeDesktop, setContainerSizeDesktop] = useState({ width: 0, height: 0 })
  const [bgFitDesktop, setBgFitDesktop] = useState({ left: 0, top: 0, width: 0, height: 0 })
  const bgReadyRefDesktop = useRef(false)
  const [isBgLandscape, setIsBgLandscape] = useState(false)
  const gridPreviewContainerRef = useRef<HTMLDivElement>(null)
  const [gridPreviewSize, setGridPreviewSize] = useState({ width: 0, height: 0 })

  useEffect(() => {
    firstViewTimeRef.current = new Date().toISOString()
  }, [])

  useEffect(() => {
    return () => {
      try {
        const cached = sessionStorage.getItem("task_img_cache")
        if (cached) {
          const cache = JSON.parse(cached)
          Object.values(cache).forEach((url) => {
            if (typeof url === "string" && url.startsWith("blob:")) {
              URL.revokeObjectURL(url)
            }
          })
        }
        sessionStorage.removeItem("task_img_cache")
      } catch {
        // best-effort cleanup
      }
    }
  }, [])

  useEffect(() => {
    firstViewTimeRef.current = new Date().toISOString()
    lastViewTimeRef.current = null
    hoverCountsRef.current = {}
    clickCountsRef.current = {}
  }, [])

  // Special creator: only from localStorage (show rating scale 1 and 5 only)
  useEffect(() => {
    const email =
      (typeof window !== "undefined" ? localStorage.getItem("current_study_creator_email") : null) ||
      (typeof window !== "undefined" ? JSON.parse(localStorage.getItem("user") || "{}")?.email : null) ||
      ""
    setIsSpecialCreator(checkIsSpecialCreator(email))
  }, [])

  useEffect(() => {
    let cancelled = false
    const run = async () => {
    try {
      setIsFetching(true)
      setFetchError(null)
      setLoadNote("Loading tasks...")

      const step2Raw = typeof window !== "undefined" ? localStorage.getItem("cs_step2") : null
      const step3Raw = typeof window !== "undefined" ? localStorage.getItem("cs_step3") : null
      const step7matrixRaw = typeof window !== "undefined" ? localStorage.getItem("cs_step7_matrix") : null
      const layerBgRaw = typeof window !== "undefined" ? localStorage.getItem("cs_step5_layer_background") : null
      const step5layerRaw = typeof window !== "undefined" ? localStorage.getItem("cs_step5_layer") : null

      if (!step7matrixRaw) throw new Error("Missing tasks in localStorage (cs_step7_matrix)")

      const creatorEmail =
        (typeof window !== "undefined" ? localStorage.getItem("current_study_creator_email") : null) ||
        (typeof window !== "undefined" ? JSON.parse(localStorage.getItem("user") || "{}")?.email : null) ||
        ""
      const isSpecialCreator = checkIsSpecialCreator(creatorEmail)

      const s2 = step2Raw ? JSON.parse(step2Raw) : {}
      const s3 = step3Raw ? JSON.parse(step3Raw) : {}
      let matrix = step7matrixRaw ? JSON.parse(step7matrixRaw) : {}
      const layerBg = layerBgRaw ? JSON.parse(layerBgRaw) : null
      const step5layer = step5layerRaw ? JSON.parse(step5layerRaw) : []

      const typeNorm = (matrix?.metadata?.study_type || s2?.study_type || s2?.metadata?.study_type || s2?.type || "")
        .toString()
        .toLowerCase()
      const normalizedType: "grid" | "layer" | "text" | "hybrid" | "video" | undefined = typeNorm.includes("video")
        ? "video"
        : typeNorm.includes("layer")
        ? "layer"
        : typeNorm.includes("text")
          ? "text"
          : typeNorm.includes("hybrid")
            ? "hybrid"
            : typeNorm.includes("grid")
              ? "grid"
              : undefined
      setStudyType(normalizedType)

      setMainQuestion(String(s2?.mainQuestion || s2?.main_question || s2?.question || ""))

      try {
        // Only layer studies use a background; ignore leftover local BG for grid/text/hybrid preview.
        const bg = layerBg?.secureUrl || layerBg?.previewUrl || null
        setBackgroundUrl(normalizedType === 'layer' ? (bg || null) : null)
      } catch {
        setBackgroundUrl(null)
      }

      const previewTransformsRaw = (() => {
        try {
          const src = matrix?.preview_layers_transforms || {}
          const fallback: Record<string, any> = {}

          // Fallback transforms from Step 5 if not in matrix
          if (Array.isArray(step5layer)) {
            step5layer.forEach((l: any) => {
              if (l?.id) fallback[l.id] = l.transform
              if (l?.name) fallback[l.name] = l.transform
            })
          }

          return { ...fallback, ...src }
        } catch {
          return {}
        }
      })()

      const normalizeTransform = (
        src?: Partial<{ x: number; y: number; width: number; height: number }>,
      ): { x: number; y: number; width: number; height: number } => ({
        x: Number(src?.x) || 0,
        y: Number(src?.y) || 0,
        width: Number(src?.width) || 100,
        height: Number(src?.height) || 100,
      })

      const rsSrc = s3 && typeof s3 === "object" ? s3 : {}
      const rs = (rsSrc as any).rating ?? (rsSrc as any).rating_scale ?? rsSrc
      const left =
        rs?.minLabel ?? rs?.min_label ?? rs?.leftLabel ?? rs?.left_label ?? rs?.left ?? rs?.min ?? ""
      const right =
        rs?.maxLabel ?? rs?.max_label ?? rs?.rightLabel ?? rs?.right_label ?? rs?.right ?? rs?.max ?? ""
      const middle = rs?.middleLabel ?? rs?.middle_label ?? rs?.middle ?? rs?.midLabel ?? rs?.mid_label ?? ""
      setScaleLabels({ left: String(left), right: String(right), middle: String(middle) })

      let respondentTasks: any[] = []
      if (Array.isArray(matrix)) {
        respondentTasks = matrix
      } else if (matrix && typeof matrix === "object") {
        if (Array.isArray((matrix as any).preview_tasks)) {
          respondentTasks = (matrix as any).preview_tasks
        } else if (Array.isArray((matrix as any).tasks)) {
          respondentTasks = (matrix as any).tasks
        } else if ((matrix as any).tasks && typeof (matrix as any).tasks === "object") {
          const buckets = (matrix as any).tasks as Record<string, any>
          if (Array.isArray(buckets["0"]) && buckets["0"].length) {
            respondentTasks = buckets["0"]
          } else {
            for (const v of Object.values(buckets)) {
              if (Array.isArray(v) && v.length) {
                respondentTasks = v
                break
              }
            }
          }
        }
      }

      const parsed: Task[] = (Array.isArray(respondentTasks) ? respondentTasks : []).map((t: any) => {
        const es = t?.elements_shown || {}
        const content = t?.elements_shown_content || {}

        if (normalizedType === "layer") {
          const layers = Object.keys(es)
            .filter((k) => {
              const isShown = Number(es[k]) === 1
              const hasContent = content?.[k] && content[k] !== null
              const hasData = hasContent && (content[k].url || content[k].transform || content[k].previewUrl || content[k].secureUrl)
              return isShown && hasContent && hasData
            })
            .map((k) => {
              const layerData = content[k]
              const layerName = String(layerData?.layer_name || "").trim() || null
              const transformSource =
                layerData?.transform ||
                (layerName ? (previewTransformsRaw as any)[layerName] : undefined) ||
                (previewTransformsRaw as any)[k] ||
                undefined
              const resolvedUrl =
                layerData?.url ||
                layerData?.secureUrl ||
                layerData?.previewUrl ||
                layerData?.content ||
                (typeof layerData === "string" ? layerData : "")
              const urlString = typeof resolvedUrl === "string" ? resolvedUrl : ""

              return {
                url: urlString,
                z: Number(layerData?.z_index ?? 0),
                layer_name: layerName,
                transform: normalizeTransform(transformSource),
              }
            })
            .sort((a, b) => a.z - b.z)
            .filter((entry) => Boolean(entry.url))

          return {
            id: String(t?.task_id ?? t?.task_index ?? Math.random()),
            type: "layer",
            layeredImages: layers,
            _elements_shown: es,
            _elements_shown_content: content,
          }
        }

        const activeKeys = Object.keys(es).filter((k) => Number(es[k]) === 1)

        let activeType: "grid" | "layer" | "text" | "hybrid" | "video" | undefined = normalizedType
        if (normalizedType === "hybrid" || t?.phase_type) {
          const hasText = Object.values(content).some((v: any) => v?.element_type === "text")
          activeType = t.phase_type || (hasText ? "text" : "grid")
        }

        const hasVideo = Object.values(content).some((v: any) => v?.element_type === "video")
        if (normalizedType === "video" || hasVideo) activeType = "video"

        const isTextTask = activeType === "text"
        const isVideoTask = activeType === "video"

        const getUrlOrContentForKey = (k: string): string | undefined => {
          const elementContent = (content as any)[k]
          if (elementContent && typeof elementContent === "object" && elementContent.content) {
            return elementContent.content
          }

          const directUrl = (es as any)[`${k}_content`]
          if (typeof directUrl === "string" && directUrl) return directUrl

          const c1: any = (content as any)[k]
          if (c1 && typeof c1 === "object" && typeof c1.url === "string") return c1.url

          const c2: any = (content as any)[`${k}_content`]
          if (c2 && typeof c2 === "object" && typeof c2.url === "string") return c2.url
          if (typeof c2 === "string") return c2

          const s2: any = (content as any)[k]
          if (typeof s2 === "string") return s2

          return undefined
        }

        const list: string[] = []
        activeKeys.forEach((k) => {
          const val = getUrlOrContentForKey(k)
          if (typeof val === "string" && val) list.push(val)
        })

        if (list.length === 0 && content && typeof content === "object") {
          Object.values(content).forEach((v: any) => {
            if (v && typeof v === "object" && typeof v.url === "string") list.push(v.url)
            if (v && typeof v === "object" && v.content) list.push(v.content)
            if (typeof v === "string") list.push(v)
          })
        }

        // Only search for extra images if not a text task
        if (!isTextTask) {
          try {
            if (list.length < 4 && es && typeof es === "object") {
              const seen = new Set(list)
              Object.entries(es as Record<string, any>).forEach(([key, val]) => {
                if (list.length >= 4) return
                if (typeof val === "string" && key.endsWith("_content") && val.startsWith("http") && !seen.has(val)) {
                  list.push(val)
                  seen.add(val)
                }
              })
            }
          } catch { }
        }

        const displayList =
          isSpecialCreator && list.length > 0 ? [...list].sort(() => Math.random() - 0.5) : list

        return {
          id: String(t?.task_id ?? t?.task_index ?? Math.random()),
          type: isTextTask ? "text" : isVideoTask ? "video" : "grid",
          leftImageUrl: isTextTask ? undefined : displayList[0],
          rightImageUrl: isTextTask ? undefined : displayList[1],
          leftLabel: "",
          rightLabel: "",
          gridUrls: displayList,
          _elements_shown: es,
          _elements_shown_content: content,
        }
      })

      if (!cancelled) setTasks(parsed)
    } catch (err: unknown) {
      console.error("Failed to load preview tasks:", err)
      if (!cancelled) setFetchError((err as Error)?.message || "Failed to load tasks")
    } finally {
      if (!cancelled) setIsFetching(false)
    }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [])

  const [currentTaskIndex, setCurrentTaskIndex] = useState(0)
  const taskStartRef = useRef<number>(Date.now())
  const [lastSelected, setLastSelected] = useState<number | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [isInitialLoading, setIsInitialLoading] = useState(true)
  const [isTaskImagesReady, setIsTaskImagesReady] = useState(false)
  const [isPreparingStudyAssets, setIsPreparingStudyAssets] = useState(false)
  const decodedTaskImageKeysRef = useRef<Set<string>>(new Set())

  const totalTasks = tasks.length

  useEffect(() => {
    setIsInitialLoading(false)
  }, [])

  useEffect(() => {
    if (tasks.length === 0 || isFetching) {
      setIsTaskImagesReady(false)
      setIsPreparingStudyAssets(false)
      return
    }

    let cancelled = false

    const prepareStudyAssets = async () => {
      setIsTaskImagesReady(false)

      const firstTaskUrls = collectTaskImageUrls(tasks[0], backgroundUrl)
      const needsImagePrep = firstTaskUrls.some((url) => !imageCacheManager.isPreloaded(url))
      setIsPreparingStudyAssets(needsImagePrep)

      if (needsImagePrep) {
        try {
          await imageCacheManager.prewarmUrls(firstTaskUrls, "critical", 4)
        } catch (error) {
          console.warn("First task asset preparation failed:", error)
        }
      }

      if (cancelled) return

      if (firstTaskUrls.length > 0) {
        decodedTaskImageKeysRef.current.add(`0:${firstTaskUrls.join("|")}`)
      }
      setIsPreparingStudyAssets(false)
      taskStartRef.current = Date.now()
      setIsTaskImagesReady(true)

      void imageCacheManager
        .prewarmRemainingStudyAssets(tasks, backgroundUrl, "low", getParticipateImageUrl)
        .catch(() => undefined)
    }

    prepareStudyAssets()

    return () => {
      cancelled = true
    }
  }, [backgroundUrl, isFetching, tasks])

  useEffect(() => {
    if (!isTaskImagesReady || tasks.length === 0) return

    const LOOK_AHEAD = 3
    for (let offset = 1; offset <= LOOK_AHEAD; offset++) {
      const nextTaskIndex = currentTaskIndex + offset
      if (nextTaskIndex >= tasks.length) break

      const nextUrls = collectTaskImageUrls(tasks[nextTaskIndex], backgroundUrl)
      if (nextUrls.length === 0) continue

      const key = `${nextTaskIndex}:${nextUrls.join("|")}`
      if (decodedTaskImageKeysRef.current.has(key)) continue
      decodedTaskImageKeysRef.current.add(key)

      void imageCacheManager.prewarmUrls(nextUrls, "high")
    }
  }, [backgroundUrl, currentTaskIndex, isTaskImagesReady, tasks])

  useEffect(() => {
    if (studyType !== "video" || tasks.length === 0) return
    const next = tasks[currentTaskIndex + 1]
    const urls = (next?.gridUrls || []).filter((url: unknown) => typeof url === "string" && String(url).includes(".m3u8"))
    prewarmVideoUrls(urls)
  }, [currentTaskIndex, studyType, tasks])

  // ResizeObserver for container size (mobile)
  useEffect(() => {
    if (!previewContainerRef.current || studyType !== "layer") return

    const updateSize = () => {
      if (previewContainerRef.current) {
        setContainerSize({
          width: previewContainerRef.current.offsetWidth,
          height: previewContainerRef.current.offsetHeight,
        })
      }
    }

    const observer = new ResizeObserver(() => {
      requestAnimationFrame(updateSize)
    })

    observer.observe(previewContainerRef.current)
    updateSize()

    // Also observe visualViewport for responsive mode changes
    if (typeof window !== "undefined" && window.visualViewport) {
      const handleResize = () => requestAnimationFrame(updateSize)
      window.visualViewport.addEventListener("resize", handleResize)
      return () => {
        observer.disconnect()
        window.visualViewport?.removeEventListener("resize", handleResize)
      }
    }

    return () => observer.disconnect()
  }, [studyType])

  // Keep mobile grid cells square without stretching row gaps on taller screens.
  useEffect(() => {
    if (!gridPreviewContainerRef.current) return

    const updateSize = () => {
      if (gridPreviewContainerRef.current) {
        setGridPreviewSize({
          width: gridPreviewContainerRef.current.offsetWidth,
          height: gridPreviewContainerRef.current.offsetHeight,
        })
      }
    }

    const observer = new ResizeObserver(() => {
      requestAnimationFrame(updateSize)
    })

    observer.observe(gridPreviewContainerRef.current)
    updateSize()

    if (typeof window !== "undefined" && window.visualViewport) {
      const handleResize = () => requestAnimationFrame(updateSize)
      window.visualViewport.addEventListener("resize", handleResize)
      return () => {
        observer.disconnect()
        window.visualViewport?.removeEventListener("resize", handleResize)
      }
    }

    return () => observer.disconnect()
  }, [currentTaskIndex, studyType, isInitialLoading])

  // Compute background fit box using useLayoutEffect (mobile)
  useLayoutEffect(() => {
    if (!bgImgRef.current || !previewContainerRef.current || studyType !== "layer" || !backgroundUrl) {
      bgReadyRef.current = false
      return
    }

    const computeFit = () => {
      const img = bgImgRef.current
      const container = previewContainerRef.current
      if (!img || !container) return

      const cw = container.offsetWidth || 0
      const ch = container.offsetHeight || 0
      if (!cw || !ch) return

      const iw = img.naturalWidth || cw
      const ih = img.naturalHeight || ch
      const scale = Math.min(cw / iw, ch / ih)
      const w = iw * scale
      const h = ih * scale
      const left = (cw - w) / 2
      const top = (ch - h) / 2

      setBgFit({ left, top, width: w, height: h })
      setIsBgLandscape(iw > ih)
      bgReadyRef.current = true
    }

    requestAnimationFrame(() => {
      if (bgImgRef.current?.complete) {
        computeFit()
      } else {
        bgImgRef.current?.addEventListener("load", computeFit, { once: true })
      }
    })
  }, [containerSize, backgroundUrl, studyType, currentTaskIndex])

  // ResizeObserver for container size (desktop)
  useEffect(() => {
    if (!previewContainerRefDesktop.current || studyType !== "layer") return

    const updateSize = () => {
      if (previewContainerRefDesktop.current) {
        setContainerSizeDesktop({
          width: previewContainerRefDesktop.current.offsetWidth,
          height: previewContainerRefDesktop.current.offsetHeight,
        })
      }
    }

    const observer = new ResizeObserver(() => {
      requestAnimationFrame(updateSize)
    })

    observer.observe(previewContainerRefDesktop.current)
    updateSize()

    if (typeof window !== "undefined" && window.visualViewport) {
      const handleResize = () => requestAnimationFrame(updateSize)
      window.visualViewport.addEventListener("resize", handleResize)
      return () => {
        observer.disconnect()
        window.visualViewport?.removeEventListener("resize", handleResize)
      }
    }

    return () => observer.disconnect()
  }, [studyType])

  // Compute background fit box using useLayoutEffect (desktop)
  useLayoutEffect(() => {
    if (!bgImgRefDesktop.current || !previewContainerRefDesktop.current || studyType !== "layer" || !backgroundUrl) {
      bgReadyRefDesktop.current = false
      return
    }

    const computeFit = () => {
      const img = bgImgRefDesktop.current
      const container = previewContainerRefDesktop.current
      if (!img || !container) return

      const cw = container.offsetWidth || 0
      const ch = container.offsetHeight || 0
      if (!cw || !ch) return

      const iw = img.naturalWidth || cw
      const ih = img.naturalHeight || ch
      const scale = Math.min(cw / iw, ch / ih)
      const w = iw * scale
      const h = ih * scale
      const left = (cw - w) / 2
      const top = (ch - h) / 2

      setBgFitDesktop({ left, top, width: w, height: h })
      bgReadyRefDesktop.current = true
    }

    requestAnimationFrame(() => {
      if (bgImgRefDesktop.current?.complete) {
        computeFit()
      } else {
        bgImgRefDesktop.current?.addEventListener("load", computeFit, { once: true })
      }
    })
  }, [containerSizeDesktop, backgroundUrl, studyType, currentTaskIndex])

  function getTaskImageCache() {
    try {
      const cached = sessionStorage.getItem("task_img_cache")
      return cached ? JSON.parse(cached) : {}
    } catch {
      return {}
    }
  }

  function setTaskImageCache(cache: Record<string, string>) {
    try {
      sessionStorage.setItem("task_img_cache", JSON.stringify(cache))
    } catch {
      // best-effort caching
    }
  }

  useEffect(() => {
    taskStartRef.current = Date.now()
    setLastSelected(null)
    firstViewTimeRef.current = new Date().toISOString()
    lastViewTimeRef.current = null
    hoverCountsRef.current = {}
    clickCountsRef.current = {}
  }, [currentTaskIndex])

  const enqueueTask = (_rating: number) => {
    // Preview mode: no-op
  }

  const handleSelect = (value: number) => {
    if (isPreparingStudyAssets || !isTaskImagesReady) return

    clickCountsRef.current[value] = (clickCountsRef.current[value] || 0) + 1

    const elapsedMs = Date.now() - taskStartRef.current
    const seconds = Number((elapsedMs / 1000).toFixed(3))
    setLastSelected(value)
    lastViewTimeRef.current = new Date().toISOString()

    enqueueTask(value)

    if (currentTaskIndex < totalTasks - 1) {
      setTimeout(() => setCurrentTaskIndex((i) => i + 1), 80)
    } else {
      setIsLoading(true)
      const nextRoute = hasPreviewPostClassificationQuestions()
        ? "/home/create-study/preview/post-classification-questions"
        : "/home/create-study/preview/thank-you"
      setTimeout(() => router.push(nextRoute), 600)
    }
  }

  const progressPct = Math.max(
    2,
    Math.min(
      100,
      Math.round(((Math.min(currentTaskIndex, Math.max(totalTasks - 1, 0)) + 1) / Math.max(totalTasks, 1)) * 100),
    ),
  )

  const task = tasks[currentTaskIndex]
  const ratingScaleValues = isSpecialCreator ? [1, 5] : [1, 2, 3, 4, 5]
  const mobileGridFrameSize = Math.max(0, Math.min(gridPreviewSize.width, gridPreviewSize.height)) || undefined
  const mobileGridFrameStyle = mobileGridFrameSize
    ? { width: mobileGridFrameSize, height: mobileGridFrameSize, zIndex: 1 }
    : { zIndex: 1 }
  const showTaskImageLoader = isInitialLoading || isPreparingStudyAssets || !isTaskImagesReady

  return (
    <div
      className="h-[100dvh] lg:h-screen lg:bg-white overflow-hidden"
      style={{ paddingTop: "max(10px, env(safe-area-inset-top))" }}
    >
      <div className={`max-w-6xl mx-auto h-full flex flex-col ${isBgLandscape ? 'px-0 sm:px-6 lg:px-8' : 'px-4 sm:px-6 lg:px-8'} pt-2 sm:pt-12 md:pt-14 lg:pt-2 pb-2 lg:flex lg:flex-col`}>
        {isFetching ? (
          <div className="p-10 text-center">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-[rgba(38,116,186,1)] mx-auto mb-4" />
            <div className="text-sm text-gray-600">{loadNote}</div>
          </div>
        ) : fetchError ? (
          <div className="p-6 text-center text-sm text-red-600">{fetchError}</div>
        ) : totalTasks === 0 ? (
          <div className="p-6 text-center text-sm text-gray-600">No tasks assigned.</div>
        ) : showTaskImageLoader ? (
          <PreparingAssetsLoader />
        ) : task?.type === "video" && isLoading ? (
          <>
            <div
              className="lg:hidden flex flex-col flex-1 min-h-0 overflow-hidden"
              style={{ paddingBottom: "max(10px, env(safe-area-inset-bottom))" }}
            >
              <div className="mb-2 sm:mb-4 flex-shrink-0">
                <div className="h-2 w-full bg-gray-200 rounded overflow-hidden mb-5 sm:mb-5">
                  <div
                    className="h-full bg-[rgba(38,116,186,1)] rounded transition-all duration-300"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <div className="text-base font-medium text-gray-800 leading-tight break-words hyphens-auto">
                  {mainQuestion || `Question ${Math.min(currentTaskIndex + 1, totalTasks)}`}
                </div>
              </div>
              <div className="flex-1 flex items-center justify-center">
                <div className="text-center">
                  <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-[rgba(38,116,186,1)] mx-auto mb-4" />
                  <h2 className="text-xl font-semibold text-gray-900">Processing your responses...</h2>
                  <p className="mt-2 text-sm text-gray-600">Please wait while we save your study data.</p>
                </div>
              </div>
            </div>
            <div className="hidden lg:flex lg:flex-col lg:flex-1 lg:min-h-0 lg:overflow-hidden">
              <div className="flex items-start justify-between text-sm text-gray-600 mb-2 gap-4 flex-shrink-0">
                <div className="text-lg font-semibold text-gray-800 flex-1 leading-tight break-words hyphens-auto max-w-[calc(100%-5rem)] line-clamp-2">
                  {mainQuestion || `Question ${Math.min(currentTaskIndex + 1, totalTasks)}`}
                </div>
              </div>
              <div className="h-1 rounded bg-gray-200 overflow-hidden flex-shrink-0">
                <div className="h-full bg-[rgba(38,116,186,1)] transition-all" style={{ width: `${progressPct}%` }} />
              </div>
              <div className="mt-2 bg-white border rounded-xl shadow-sm p-3 flex-1 min-h-0 flex flex-col overflow-hidden xl:max-h-[780px]">
                <div className="p-6 text-center flex-1 flex flex-col items-center justify-center">
                  <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-[rgba(38,116,186,1)] mx-auto mb-4" />
                  <h2 className="text-xl font-semibold text-gray-900">Processing your responses...</h2>
                  <p className="mt-2 text-sm text-gray-600">Please wait while we save your study data.</p>
                </div>
              </div>
            </div>
          </>
        ) : task?.type === "video" ? (
          <VideoTaskExperience
            key={currentTaskIndex}
            urls={task.gridUrls || []}
            upcomingUrls={tasks[currentTaskIndex + 1]?.gridUrls || []}
            mainQuestion={mainQuestion}
            taskNumber={currentTaskIndex + 1}
            totalTasks={totalTasks}
            progressPct={progressPct}
            ratingScaleValues={ratingScaleValues}
            isSpecialCreator={isSpecialCreator}
            scaleLabels={scaleLabels}
            lastSelected={lastSelected}
            onSelect={handleSelect}
            onCollectionStart={() => {
              taskStartRef.current = Date.now()
              firstViewTimeRef.current = new Date().toISOString()
            }}
            onHover={(n) => {
              hoverCountsRef.current[n] = (hoverCountsRef.current[n] || 0) + 1
              lastViewTimeRef.current = new Date().toISOString()
            }}
          />
        ) : (
          <>
            {/* Mobile Layout */}
            <div
              className="lg:hidden flex flex-col flex-1 min-h-0 overflow-hidden"
              style={{ paddingBottom: "max(10px, env(safe-area-inset-bottom))" }}
            >
              {/* Progress Section */}
              <div className={`mb-2 sm:mb-4 flex-shrink-0 ${isBgLandscape ? 'px-4 sm:px-0' : ''}`}>
                <div className="h-2 w-full bg-gray-200 rounded overflow-hidden mb-5 sm:mb-5">
                  <div
                    className="h-full bg-[rgba(38,116,186,1)] rounded transition-all duration-300"
                    style={{ width: `${progressPct}%` }}
                  ></div>
                </div>
                <div className="text-base font-medium text-gray-800 leading-tight break-words hyphens-auto">
                  {mainQuestion || `Question ${Math.min(currentTaskIndex + 1, totalTasks)}`}
                </div>
              </div>

              {/* Main Content */}
              <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                {isLoading ? (
                  <div className="flex-1 flex items-center justify-center">
                    <div className="text-center">
                      <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-[rgba(38,116,186,1)] mx-auto mb-4"></div>
                      <h2 className="text-xl font-semibold text-gray-900">Processing your responses...</h2>
                      <p className="mt-2 text-sm text-gray-600">Please wait while we save your study data.</p>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className={`flex-1 flex items-center justify-center min-h-0 overflow-hidden ${(task?.type === 'layer') && isBgLandscape ? 'px-0' : 'px-2'}`}>
                      {task?.type === "layer" ? (
                        <div className="relative w-full h-full flex items-center justify-center">
                          <div ref={previewContainerRef} className={`relative aspect-square h-full max-h-full w-auto max-w-full min-h-0 ${isBgLandscape ? '' : 'sm:max-w-sm md:max-w-md'}`}>
                            {backgroundUrl && (
                              <img
                                ref={bgImgRef}
                                src={getCachedUrl(backgroundUrl) || "/placeholder.svg"}
                                alt="Background"
                                decoding="async"
                                loading="eager"
                                fetchPriority="high"
                                width={600}
                                height={600}
                                className="absolute inset-0 m-auto h-full w-full object-contain"
                                style={{ zIndex: 0 }}
                                onLoad={() => {
                                  requestAnimationFrame(() => {
                                    const cw = previewContainerRef.current?.offsetWidth || 0
                                    const ch = previewContainerRef.current?.offsetHeight || 0
                                    if (!cw || !ch) return
                                    const iw = bgImgRef.current?.naturalWidth || cw
                                    const ih = bgImgRef.current?.naturalHeight || ch
                                    const scale = Math.min(cw / iw, ch / ih)
                                    const w = iw * scale
                                    const h = ih * scale
                                    const left = (cw - w) / 2
                                    const top = (ch - h) / 2
                                    setBgFit({ left, top, width: w, height: h })
                                    setIsBgLandscape(iw > ih)
                                    bgReadyRef.current = true
                                  })
                                }}
                              />
                            )}
                            {(() => {
                              const efwNum = bgFit.width || (previewContainerRef.current?.offsetWidth || 0)
                              const efhNum = bgFit.height || (previewContainerRef.current?.offsetHeight || 0)
                              const efl = bgFit.left ?? 0
                              const eft = bgFit.top ?? 0
                              const efw = efwNum || undefined
                              const efh = efhNum || undefined
                              const bgFitKey = `${efl}-${eft}-${efw}-${efh}-${currentTaskIndex}`
                              return (
                                <div
                                  className="absolute overflow-hidden"
                                  style={{ left: efl, top: eft, width: efw ?? '100%', height: efh ?? '100%', zIndex: 1 }}
                                  key={bgFitKey}
                                >
                                  {task?.layeredImages?.map((img: any, idx: number) => {
                                    const resolved = getCachedUrl(img.url) || "/placeholder.svg"
                                    const t = img.transform || { x: 0, y: 0, width: 100, height: 100 }
                                    const widthPct = Math.max(1, Math.min(100, Number(t.width) || 100))
                                    const heightPct = Math.max(1, Math.min(100, Number(t.height) || 100))
                                    const leftPct = Math.max(0, Math.min(100 - widthPct, Number(t.x) || 0))
                                    const topPct = Math.max(0, Math.min(100 - heightPct, Number(t.y) || 0))
                                    return (
                                      <img
                                        key={`${img.url}-${idx}`}
                                        src={resolved || "/placeholder.svg"}
                                        alt={String(img.z)}
                                        decoding="async"
                                        loading="eager"
                                        fetchPriority="high"
                                        className="absolute object-contain"
                                        style={{
                                          zIndex: (img.z ?? 0),
                                          position: 'absolute',
                                          top: `${topPct}%`,
                                          left: `${leftPct}%`,
                                          width: `calc(${widthPct}% + 1.5px)`,
                                          height: `calc(${heightPct}% + 1.5px)`,
                                        }}
                                        onError={(event) => {
                                          const node = event.currentTarget
                                          if (node.dataset.retryAttempt === "1") {
                                            node.style.visibility = "hidden"
                                            console.error("Layer image failed to load:", img.url)
                                            return
                                          }

                                          node.dataset.retryAttempt = "1"
                                          node.removeAttribute("src")
                                          setTimeout(() => {
                                            node.style.visibility = "visible"
                                            node.src = resolved || "/placeholder.svg"
                                          }, 120)
                                        }}
                                      />
                                    )
                                  })}
                                </div>
                              )
                            })()}
                            {/* Next-task warmup is handled by idle prewarm in useEffect above. */}
                            {/* Rendering hidden <img> tags here used to crash mobile Safari on large layer PNGs. */}
                          </div>
                        </div>
                      ) : task?.type === "text" ? (
                        <div className="w-full h-full flex flex-col items-stretch justify-start overflow-hidden relative gap-4 p-4 pt-14 sm:gap-5">
                          {task?.gridUrls?.map((statement, idx) => (
                            <div
                              key={idx}
                              className="w-full flex items-center justify-start text-left px-2 py-1 rounded-lg"
                              style={{
                                minHeight: "32px",
                                fontSize: "clamp(18px, 4vw, 22px)",
                                overflowWrap: "break-word",
                                wordBreak: "break-word",
                              }}
                            >
                              {statement}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div ref={gridPreviewContainerRef} className="w-full h-full flex items-center justify-center overflow-hidden relative">
                          {backgroundUrl && (
                            <img
                              src={getCachedUrl(backgroundUrl) || "/placeholder.svg"}
                              alt="Background"
                              decoding="async"
                              loading="eager"
                              fetchPriority="high"
                              className="absolute inset-0 w-full h-full object-cover"
                              style={{ zIndex: 0 }}
                            />
                          )}
                          {task?.gridUrls && task.gridUrls.length === 3 ? (
                            // Keep a consistent minimal gap without forcing square cells
                            <div className="relative mx-auto grid max-w-full grid-cols-2 grid-rows-2 gap-2" style={mobileGridFrameStyle}>
                              <div className="contents">
                                {task.gridUrls.slice(0, 2).map((url: string, i: number) => (
                                  <div key={i} className="flex h-full w-full items-center justify-center overflow-hidden">
                                    <Image
                                      src={getCachedUrl(url) || "/placeholder.svg"}
                                      alt={`element-${i + 1}`}
                                      width={299}
                                      height={299}
                                      className="h-full w-full object-contain"
                                      loading="eager"
                                      fetchPriority="high"
                                      unoptimized={url?.includes('blob.core.windows.net')}
                                    />
                                  </div>
                                ))}
                              </div>
                              <div className="col-span-2 flex h-full w-full justify-center">
                                <div className="flex h-full w-[calc((100%-0.5rem)/2)] items-center justify-center overflow-hidden">
                                  <Image
                                    src={getCachedUrl(task.gridUrls[2]) || "/placeholder.svg"}
                                    alt="element-3"
                                    width={299}
                                    height={299}
                                    className="h-full w-full object-contain"
                                    loading="eager"
                                    fetchPriority="high"
                                    unoptimized={task.gridUrls[2]?.includes('blob.core.windows.net')}
                                  />
                                </div>
                              </div>
                            </div>
                          ) : task?.gridUrls && task.gridUrls.length > 3 ? (
                            <div className="grid max-w-full grid-cols-2 grid-rows-2 gap-2 overflow-hidden place-items-center relative" style={mobileGridFrameStyle}>
                              {task.gridUrls.slice(0, 4).map((url: string, i: number) => (
                                <div key={i} className="flex h-full w-full items-center justify-center overflow-hidden">
                                  <Image
                                    src={getCachedUrl(url) || "/placeholder.svg"}
                                    alt={`element-${i + 1}`}
                                    width={299}
                                    height={299}
                                    className="h-full w-full object-contain"
                                    loading="eager"
                                    fetchPriority="high"
                                    unoptimized={url?.includes('blob.core.windows.net')}
                                  />
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div className="grid max-w-full grid-cols-2 gap-2 overflow-hidden place-items-center relative min-w-0" style={mobileGridFrameStyle}>
                              <div className="flex h-full w-full min-w-0 items-center justify-center overflow-hidden">
                                {task?.leftImageUrl ? (
                                  <Image
                                    src={getCachedUrl(task.leftImageUrl) || "/placeholder.svg"}
                                    alt="left"
                                    width={299}
                                    height={299}
                                    className="h-full w-full object-contain"
                                    loading="eager"
                                    fetchPriority="high"
                                    unoptimized={task.leftImageUrl?.includes("blob.core.windows.net")}
                                  />
                                ) : null}
                              </div>
                              <div className="flex h-full w-full min-w-0 items-center justify-center overflow-hidden">
                                {task?.rightImageUrl ? (
                                  <Image
                                    src={getCachedUrl(task.rightImageUrl) || "/placeholder.svg"}
                                    alt="right"
                                    width={299}
                                    height={299}
                                    className="h-full w-full object-contain"
                                    loading="eager"
                                    fetchPriority="high"
                                    unoptimized={task.rightImageUrl?.includes("blob.core.windows.net")}
                                  />
                                ) : null}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {studyType === "grid" && (
                      <div className={`grid grid-cols-2 gap-4 text-xs sm:text-sm font-semibold text-gray-800 mb-2 flex-shrink-0 ${isBgLandscape ? 'px-6 sm:px-2' : 'px-2'}`}>
                        <div className="text-center text-balance">{task?.leftLabel ?? ""}</div>
                        <div className="text-center text-balance">{task?.rightLabel ?? ""}</div>
                      </div>
                    )}

                    {/* Rating scale labels - hidden for special creators */}
                    {!isSpecialCreator && (
                      <div className={`flex flex-col items-start mb-6 gap-3 mt-[1px] ${isBgLandscape ? 'px-8 sm:px-4' : 'px-4'}`}>
                        <div className="flex items-center gap-[9px]">
                          <div className="h-6 w-6 rounded-full border-2 border-gray-300 flex items-center justify-center text-xs font-semibold text-gray-700 flex-shrink-0">
                            1
                          </div>
                          {scaleLabels.left && (
                            <div className="text-xs font-medium text-gray-700 leading-tight">
                              {scaleLabels.left}
                            </div>
                          )}
                        </div>

                        {scaleLabels.middle && (
                          <div className="flex items-center gap-[9px]">
                            <div className="h-6 w-6 rounded-full border-2 border-gray-300 flex items-center justify-center text-xs font-semibold text-gray-700 flex-shrink-0">
                              3
                            </div>
                            <div className="text-xs font-medium text-gray-700 leading-tight">
                              {scaleLabels.middle}
                            </div>
                          </div>
                        )}

                        <div className="flex items-center gap-[9px]">
                          <div className="h-6 w-6 rounded-full border-2 border-gray-300 flex items-center justify-center text-xs font-semibold text-gray-700 flex-shrink-0">
                            5
                          </div>
                          {scaleLabels.right && (
                            <div className="text-xs font-medium text-gray-700 leading-tight">
                              {scaleLabels.right}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Rating Scale */}
                    <div
                      className={`mt-auto pb-2 flex-shrink-0 ${isBgLandscape ? 'px-6 sm:px-2' : 'px-2'}`}
                      style={{ paddingBottom: "max(10px, env(safe-area-inset-bottom))" }}
                    >
                      <div className="flex items-center justify-center mb-2">
                        {isSpecialCreator ? (
                          /* Thumbs up/down for special creators */
                          <div className="flex items-center justify-center gap-4">
                            <button
                              onClick={() => handleSelect(1)}
                              className={`h-12 w-12 sm:h-14 sm:w-14 rounded-full border-2 transition-colors flex items-center justify-center flex-shrink-0 ${lastSelected === 1
                                ? "bg-[rgba(38,116,186,1)] border-[rgba(38,116,186,1)]"
                                : "bg-white border-gray-300 hover:border-[rgba(38,116,186,1)]"
                                }`}
                              onMouseEnter={() => {
                                hoverCountsRef.current[1] = (hoverCountsRef.current[1] || 0) + 1
                                lastViewTimeRef.current = new Date().toISOString()
                              }}
                            >
                              <ThumbsDown 
                                className={`h-6 w-6 sm:h-7 sm:w-7 ${lastSelected === 1 ? "text-white" : "text-[rgba(38,116,186,1)]"}`} 
                              />
                            </button>
                            <button
                              onClick={() => handleSelect(5)}
                              className={`h-12 w-12 sm:h-14 sm:w-14 rounded-full border-2 transition-colors flex items-center justify-center flex-shrink-0 ${lastSelected === 5
                                ? "bg-[rgba(38,116,186,1)] border-[rgba(38,116,186,1)]"
                                : "bg-white border-gray-300 hover:border-[rgba(38,116,186,1)]"
                                }`}
                              onMouseEnter={() => {
                                hoverCountsRef.current[5] = (hoverCountsRef.current[5] || 0) + 1
                                lastViewTimeRef.current = new Date().toISOString()
                              }}
                            >
                              <ThumbsUp 
                                className={`h-6 w-6 sm:h-7 sm:w-7 ${lastSelected === 5 ? "text-white" : "text-[rgba(38,116,186,1)]"}`} 
                              />
                            </button>
                          </div>
                        ) : (
                          /* Regular rating scale for non-special creators */
                          <div className={`flex items-center mx-auto ${ratingScaleValues.length === 2 ? 'justify-center gap-6' : 'justify-between w-full max-w-[320px]'}`}>
                            {ratingScaleValues.map((n) => {
                              const selected = lastSelected === n
                              return (
                                <button
                                  key={n}
                                  onClick={() => handleSelect(n)}
                                  className={`h-10 w-10 sm:h-12 sm:w-12 rounded-full border-2 transition-colors text-sm sm:text-base font-semibold flex-shrink-0 ${selected
                                    ? "bg-[rgba(38,116,186,1)] text-white border-[rgba(38,116,186,1)]"
                                    : "bg-white text-gray-700 border-gray-300 hover:border-gray-400"
                                    }`}
                                  onMouseEnter={() => {
                                    hoverCountsRef.current[n] = (hoverCountsRef.current[n] || 0) + 1
                                    lastViewTimeRef.current = new Date().toISOString()
                                  }}
                                >
                                  {n}
                                </button>
                              )
                            })}
                          </div>
                        )}
                      </div>


                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Desktop Layout */}
            <div className="hidden lg:flex lg:flex-col lg:flex-1 lg:min-h-0 lg:overflow-hidden">
              <div className="flex items-start justify-between text-sm text-gray-600 mb-2 gap-4 flex-shrink-0">
                <div className="text-lg font-semibold text-gray-800 flex-1 leading-tight break-words hyphens-auto max-w-[calc(100%-5rem)] line-clamp-2">
                  {mainQuestion || `Question ${Math.min(currentTaskIndex + 1, totalTasks)}`}
                </div>
              </div>
              <div className="h-1 rounded bg-gray-200 overflow-hidden flex-shrink-0">
                <div className="h-full bg-[rgba(38,116,186,1)] transition-all" style={{ width: `${progressPct}%` }} />
              </div>

              <div className="mt-2 bg-white border rounded-xl shadow-sm p-3 flex-1 min-h-0 flex flex-col overflow-hidden xl:max-h-[780px]">
                {isLoading ? (
                  <div className="p-6 text-center flex-1 flex flex-col items-center justify-center">
                    <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-[rgba(38,116,186,1)] mx-auto mb-4"></div>
                    <h2 className="text-xl font-semibold text-gray-900">Processing your responses...</h2>
                    <p className="mt-2 text-sm text-gray-600">Please wait while we save your study data.</p>
                  </div>
                ) : (
                  <div className="flex flex-col flex-1 min-h-0">
                    {task?.type === "layer" ? (
                      <div className="flex justify-center flex-1 min-h-0 overflow-hidden">
                        <div ref={previewContainerRefDesktop} className="relative w-full max-w-lg h-full max-h-[45vh] lg:max-h-[55vh] xl:max-h-[60vh] overflow-hidden" style={{ aspectRatio: '1/1' }}>
                          <div className="relative w-full h-full">
                            {backgroundUrl && (
                              <img
                                ref={bgImgRefDesktop}
                                src={getCachedUrl(backgroundUrl) || "/placeholder.svg"}
                                alt="Background"
                                decoding="async"
                                loading="eager"
                                fetchPriority="high"
                                width={800}
                                height={800}
                                className="absolute inset-0 m-auto h-full w-full object-contain"
                                style={{ zIndex: 0 }}
                                onLoad={() => {
                                  requestAnimationFrame(() => {
                                    const cw = previewContainerRefDesktop.current?.offsetWidth || 0
                                    const ch = previewContainerRefDesktop.current?.offsetHeight || 0
                                    if (!cw || !ch) return
                                    const iw = bgImgRefDesktop.current?.naturalWidth || cw
                                    const ih = bgImgRefDesktop.current?.naturalHeight || ch
                                    const scale = Math.min(cw / iw, ch / ih)
                                    const w = iw * scale
                                    const h = ih * scale
                                    const left = (cw - w) / 2
                                    const top = (ch - h) / 2
                                    setBgFitDesktop({ left, top, width: w, height: h })
                                    bgReadyRefDesktop.current = true
                                  })
                                }}
                              />
                            )}
                            {(() => {
                              const efwNum = bgFitDesktop.width || (previewContainerRefDesktop.current?.offsetWidth || 0)
                              const efhNum = bgFitDesktop.height || (previewContainerRefDesktop.current?.offsetHeight || 0)
                              const efl = bgFitDesktop.left ?? 0
                              const eft = bgFitDesktop.top ?? 0
                              const efw = efwNum || undefined
                              const efh = efhNum || undefined
                              const bgFitKey = `${efl}-${eft}-${efw}-${efh}-${currentTaskIndex}-desktop`
                              return (
                                <div
                                  className="absolute overflow-hidden"
                                  style={{ left: efl, top: eft, width: efw ?? '100%', height: efh ?? '100%', zIndex: 1 }}
                                  key={bgFitKey}
                                >
                                  {task?.layeredImages?.map((img: any, idx: number) => {
                                    const resolved = getCachedUrl(img.url) || "/placeholder.svg"
                                    const t = img.transform || { x: 0, y: 0, width: 100, height: 100 }
                                    const widthPct = Math.max(1, Math.min(100, Number(t.width) || 100))
                                    const heightPct = Math.max(1, Math.min(100, Number(t.height) || 100))
                                    const leftPct = Math.max(0, Math.min(100 - widthPct, Number(t.x) || 0))
                                    const topPct = Math.max(0, Math.min(100 - heightPct, Number(t.y) || 0))
                                    return (
                                      <img
                                        key={`${img.url}-${idx}`}
                                        src={resolved || "/placeholder.svg"}
                                        alt={String(img.z)}
                                        decoding="async"
                                        loading="eager"
                                        fetchPriority="high"
                                        className="absolute object-contain"
                                        style={{
                                          zIndex: (img.z ?? 0),
                                          position: 'absolute',
                                          top: `${topPct}%`,
                                          left: `${leftPct}%`,
                                          width: `calc(${widthPct}% + 1.5px)`,
                                          height: `calc(${heightPct}% + 1.5px)`,
                                        }}
                                        onError={(event) => {
                                          const node = event.currentTarget
                                          if (node.dataset.retryAttempt === "1") {
                                            node.style.visibility = "hidden"
                                            console.error("Layer image failed to load:", img.url)
                                            return
                                          }

                                          node.dataset.retryAttempt = "1"
                                          node.removeAttribute("src")
                                          setTimeout(() => {
                                            node.style.visibility = "visible"
                                            node.src = resolved || "/placeholder.svg"
                                          }, 120)
                                        }}
                                      />
                                    )
                                  })}
                                </div>
                              )
                            })()}
                            {/* Next-task warmup is handled by idle prewarm in useEffect above. */}
                          </div>
                        </div>
                      </div>
                    ) : task?.type === "text" ? (
                      <div className="w-full flex-1 min-h-0 flex flex-col items-center justify-center overflow-hidden relative gap-2 p-4 max-h-[45vh] lg:max-h-[55vh] xl:max-h-[60vh]">
                        {task?.gridUrls?.map((statement, idx) => (
                          <div
                            key={idx}
                            className="w-full flex items-center justify-center text-center px-4 py-3 rounded-xl transition-colors"
                            style={{
                              height: `${100 / (task?.gridUrls?.length || 1)}%`,
                              maxHeight: "120px",
                              fontSize: "clamp(14px, 1.2vw, 20px)",
                              overflowWrap: "break-word",
                              wordBreak: "break-word",
                            }}
                          >
                            {statement}
                          </div>
                        ))}
                      </div>
                    ) : (
                      (() => {
                        const urls = (
                          task?.gridUrls && task.gridUrls.length
                            ? task.gridUrls
                            : [task?.leftImageUrl, task?.rightImageUrl].filter(Boolean)
                        ) as string[]

                        if (urls.length <= 2) {
                          return (
                            <div className="flex justify-center items-center w-full flex-1 min-h-0 max-w-lg mx-auto relative max-h-[45vh] lg:max-h-[55vh] xl:max-h-[60vh]" style={{ aspectRatio: '1/1' }}>
                              {backgroundUrl && (
                                <img
                                  src={getCachedUrl(backgroundUrl) || "/placeholder.svg"}
                                  alt="Background"
                                  decoding="async"
                                  loading="eager"
                                  fetchPriority="high"
                                  className="absolute inset-0 w-full h-full object-cover"
                                  style={{ zIndex: 0 }}
                                />
                              )}
                              <div className="grid grid-cols-2 gap-2 w-full h-full relative" style={{ zIndex: 1 }}>
                                <div className="w-full h-full min-w-0 overflow-hidden flex items-center justify-center">
                                  {urls[0] && (
                                    <Image
                                      src={getCachedUrl(urls[0]) || "/placeholder.svg"}
                                      alt="left"
                                      width={300}
                                      height={300}
                                      className="max-h-full max-w-full object-contain"
                                      loading="eager"
                                      unoptimized={urls[0]?.includes("blob.core.windows.net")}
                                    />
                                  )}
                                </div>
                                <div className="w-full h-full min-w-0 overflow-hidden flex items-center justify-center">
                                  {urls[1] && (
                                    <Image
                                      src={getCachedUrl(urls[1]) || "/placeholder.svg"}
                                      alt="right"
                                      width={300}
                                      height={300}
                                      className="max-h-full max-w-full object-contain"
                                      loading="eager"
                                      unoptimized={urls[1]?.includes("blob.core.windows.net")}
                                    />
                                  )}
                                </div>
                              </div>
                            </div>
                          )
                        }

                        if (urls.length === 3) {
                          return (
                            <div className="relative max-w-lg mx-auto flex-1 min-h-0 w-full">
                              {backgroundUrl && (
                                <img
                                  src={getCachedUrl(backgroundUrl) || "/placeholder.svg"}
                                  alt="Background"
                                  decoding="async"
                                  loading="eager"
                                  fetchPriority="high"
                                  className="absolute inset-0 w-full h-full object-cover"
                                  style={{ zIndex: 0 }}
                                />
                              )}
                              <div className="flex w-full flex-col gap-2" style={{ zIndex: 1 }}>
                                <div className="grid grid-cols-2 gap-2 items-start">
                                  {urls.slice(0, 2).map((url, i) => (
                                    <div key={i} className="w-full overflow-hidden">
                                      <Image
                                        src={getCachedUrl(url as string) || "/placeholder.svg"}
                                        alt={`element-${i + 1}`}
                                        width={300}
                                        height={300}
                                        className="h-auto w-full object-contain"
                                        unoptimized={(url as string)?.includes("blob.core.windows.net")}
                                      />
                                    </div>
                                  ))}
                                </div>
                                <div className="flex w-full justify-center">
                                  <div className="w-[calc((100%-0.5rem)/2)] overflow-hidden">
                                    <Image
                                      src={getCachedUrl(urls[2] as string) || "/placeholder.svg"}
                                      alt="element-3"
                                      width={300}
                                      height={300}
                                      className="h-auto w-full object-contain"
                                      unoptimized={(urls[2] as string)?.includes("blob.core.windows.net")}
                                    />
                                  </div>
                                </div>
                              </div>
                            </div>
                          )
                        }

                        return (
                          <div className="grid grid-cols-2 gap-2 relative max-w-lg mx-auto w-full items-start">
                            {backgroundUrl && (
                              <img
                                src={getCachedUrl(backgroundUrl) || "/placeholder.svg"}
                                alt="Background"
                                decoding="async"
                                loading="eager"
                                fetchPriority="high"
                                className="absolute inset-0 w-full h-full object-cover"
                                style={{ zIndex: 0 }}
                              />
                            )}
                            {urls.slice(0, 4).map((url, i) => (
                              <div
                                key={i}
                                className="w-full overflow-hidden flex items-start justify-center"
                                style={{ zIndex: 1 }}
                              >
                                <Image
                                  src={getCachedUrl(url as string) || "/placeholder.svg"}
                                  alt={`element-${i + 1}`}
                                  width={300}
                                  height={300}
                                  className="h-auto w-full object-contain"
                                  unoptimized={(url as string)?.includes("blob.core.windows.net")}
                                />
                              </div>
                            ))}
                          </div>
                        )
                      })()
                    )}

                    <div className="w-full flex-shrink-0 mt-auto">
                      {/* Labels - fixed section */}
                      <div className="grid grid-cols-2 gap-4 text-sm font-semibold text-gray-800 flex-shrink-0 mt-2">
                        <div className="text-center text-balance">{task?.leftLabel ?? ""}</div>
                        <div className="text-center text-balance">{task?.rightLabel ?? ""}</div>
                      </div>

                      {/* Scale labels - fixed section - hidden for special creators */}
                      {!isSpecialCreator && (
                        <div className="mx-auto flex w-fit max-w-full flex-col items-start justify-center gap-1 px-2 flex-shrink-0 mt-1">
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <div className="h-7 w-7 rounded-full border-2 border-gray-300 flex items-center justify-center text-xs font-semibold text-gray-700 flex-shrink-0">
                              1
                            </div>
                            {scaleLabels.left && (
                              <div className="text-sm font-medium text-gray-800 leading-tight whitespace-nowrap overflow-hidden text-ellipsis flex-shrink-0">
                                {scaleLabels.left}
                              </div>
                            )}
                          </div>

                          {scaleLabels.middle && (
                            <div className="flex items-center gap-2 flex-shrink-0">
                              <div className="h-7 w-7 rounded-full border-2 border-gray-300 flex items-center justify-center text-xs font-semibold text-gray-700 flex-shrink-0">
                                3
                              </div>
                              <div className="text-sm font-medium text-gray-800 leading-tight whitespace-nowrap overflow-hidden text-ellipsis flex-shrink-0">
                                {scaleLabels.middle}
                              </div>
                            </div>
                          )}

                          <div className="flex items-center gap-2 flex-shrink-0">
                            <div className="h-7 w-7 rounded-full border-2 border-gray-300 flex items-center justify-center text-xs font-semibold text-gray-700 flex-shrink-0">
                              5
                            </div>
                            {scaleLabels.right && (
                              <div className="text-sm font-medium text-gray-800 leading-tight whitespace-nowrap overflow-hidden text-ellipsis flex-shrink-0">
                                {scaleLabels.right}
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Rating buttons - fixed at bottom */}
                      <div className="w-full max-w-2xl mx-auto flex-shrink-0 pt-2">
                        <div className="flex items-center justify-center">
                          {isSpecialCreator ? (
                            /* Thumbs up/down for special creators */
                            <div className="flex items-center justify-center gap-4">
                              <button
                                onClick={() => handleSelect(1)}
                                className={`h-12 w-12 lg:h-14 lg:w-14 rounded-full border-2 transition-colors flex items-center justify-center flex-shrink-0 ${lastSelected === 1
                                  ? "bg-[rgba(38,116,186,1)] border-[rgba(38,116,186,1)]"
                                  : "bg-white border-gray-300 hover:border-[rgba(38,116,186,1)]"
                                  }`}
                                onMouseEnter={() => {
                                  hoverCountsRef.current[1] = (hoverCountsRef.current[1] || 0) + 1
                                  lastViewTimeRef.current = new Date().toISOString()
                                }}
                              >
                                <ThumbsDown
                                  className={`h-6 w-6 lg:h-7 lg:w-7 ${lastSelected === 1 ? "text-white" : "text-[rgba(38,116,186,1)]"}`}
                                />
                              </button>
                              <button
                                onClick={() => handleSelect(5)}
                                className={`h-12 w-12 lg:h-14 lg:w-14 rounded-full border-2 transition-colors flex items-center justify-center flex-shrink-0 ${lastSelected === 5
                                  ? "bg-[rgba(38,116,186,1)] border-[rgba(38,116,186,1)]"
                                  : "bg-white border-gray-300 hover:border-[rgba(38,116,186,1)]"
                                  }`}
                                onMouseEnter={() => {
                                  hoverCountsRef.current[5] = (hoverCountsRef.current[5] || 0) + 1
                                  lastViewTimeRef.current = new Date().toISOString()
                                }}
                              >
                                <ThumbsUp
                                  className={`h-6 w-6 lg:h-7 lg:w-7 ${lastSelected === 5 ? "text-white" : "text-[rgba(38,116,186,1)]"}`}
                                />
                              </button>
                            </div>
                          ) : (
                            /* Regular rating scale for non-special creators */
                            <div className="flex items-center justify-center gap-3">
                              {ratingScaleValues.map((n) => {
                                const selected = lastSelected === n
                                return (
                                  <button
                                    key={n}
                                    onClick={() => handleSelect(n)}
                                    className={`h-10 w-10 lg:h-11 lg:w-11 rounded-full border-2 transition-colors text-sm font-semibold flex-shrink-0 ${selected
                                      ? "bg-[rgba(38,116,186,1)] text-white border-[rgba(38,116,186,1)]"
                                      : "bg-white text-gray-700 border-gray-300 hover:border-gray-400"
                                      }`}
                                    onMouseEnter={() => {
                                      hoverCountsRef.current[n] = (hoverCountsRef.current[n] || 0) + 1
                                      lastViewTimeRef.current = new Date().toISOString()
                                    }}
                                  >
                                    {n}
                                  </button>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div >
  )
}