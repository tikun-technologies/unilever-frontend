/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  type ApiDesignConstraint,
  designConstraintsToApiPayload,
  readDesignConstraintsFromLocalStorage,
} from "@/lib/utils/designConstraintsStorage"
import { buildAgeDistributionPayload } from "@/lib/utils/audienceSegmentationValidation"
import type { TaskGenerationPrecheckResponse } from "@/lib/utils/taskGenerationPrecheck"
import {
  isTaskResultNotReady,
  presentTaskGenerationStatus,
  resolveTaskGenerationUpdate,
  TASK_GENERATION_CANCELLED_MESSAGE,
} from "@/lib/utils/taskGenerationProgress"
import { API_BASE_URL } from "./LoginApi"
import {
  ANALYTICS_SHARE_HEADER,
  SHARE_REVOKED_MESSAGE,
  emitAnalyticsShareRevoked,
  getAnalyticsShareToken,
  isShareRevokedDetail,
} from "@/lib/analyticsShare"

// Types that mirror backend contract
export type StudyType = "grid" | "layer" | "text" | "hybrid" | "video"

const CLASSIFICATION_ID_MAX_LENGTH = 10

export function normalizeClassificationId(value: unknown, fallback: string): string {
  const raw = value == null || String(value).trim().length === 0 ? fallback : String(value)
  return raw.substring(0, CLASSIFICATION_ID_MAX_LENGTH)
}

export interface RatingScalePayload {
  min_value: number
  max_value: number
  min_label: string
  max_label: string
  middle_label: string
}

export interface GenderDistributionPayload {
  [key: string]: number
}

export interface AgeDistributionPayload {
  [key: string]: number
}

export interface AudienceSegmentationPayload {
  number_of_respondents?: number
  country: string
  gender_distribution: GenderDistributionPayload
  age_distribution: AgeDistributionPayload
  aspect_ratio?: string
}

export interface ElementPayload {
  element_id: string
  name: string
  description: string
  element_type: "image" | "text" | "video"
  content: string // URL to the uploaded image
  alt_text: string
  category_id: string
}

export interface CategoryPayload {
  category_id: string
  name: string
  order: number
  phase_type?: "grid" | "text" | "video"
}

export interface StudyLayerPayload {
  layer_id: string
  name: string
  description: string
  z_index: number
  order: number
  images: string[] // uploaded image URLs
  transform?: {
    x: number
    y: number
    width: number
    height: number
  }
  // Fallback properties if transform is not provided
  x?: number
  y?: number
  width?: number
  height?: number
}

// NEW: Classification Question Types
export interface AnswerOptionPayload {
  id: string
  text: string
  order?: number
  /** Maximum respondents who may select this option. Omitted when there is no cap. */
  max_respondents?: number
}

export interface ClassificationQuestionPayload {
  question_id: string
  question_text: string
  question_type: string // "multiple_choice", "text", "rating", etc.
  is_required: boolean
  order: number
  answer_options?: AnswerOptionPayload[]
  config?: Record<string, any>
  optional_classification_question?: boolean
}

export interface CreateStudyPayload {
  title: string
  background: string
  language: string
  main_question: string
  orientation_text: string
  study_type: StudyType
  aspect_ratio?: string
  rating_scale: RatingScalePayload
  audience_segmentation: AudienceSegmentationPayload
  elements?: ElementPayload[]
  study_layers?: StudyLayerPayload[]
  categories?: CategoryPayload[] // NEW: Optional categories for grid studies
  classification_questions?: ClassificationQuestionPayload[] // NEW: Optional classification questions
  background_image_url?: string | null // Layer BG; null clears existing DB value
  phase_order?: ("grid" | "text" | "mix")[] // NEW: Phase order for hybrid studies
  toggle_shuffle?: boolean // NEW: Shuffle classification questions
  project_id?: string
  product_keys?: Array<{ name: string; percentage: number }> // Optional; special creators only
  design_constraints?: Array<{
    id?: string
    name: string
    anchors: Array<{ layer_id: string; image_id: string }>
    blocked: Array<{ layer_id: string; image_id: string }>
    created_at?: number
  }>
}

export type DesignMetric = "Top Down" | "Bottom Up" | "Response Time"
export type SavedDesignType = "configurator" | "input"

export interface SavedDesignSegmentPayload {
  id?: string
  label?: string
  section_key?: string
  value_key?: string
}

export interface SavedDesignComparisonSegment {
  key: string
  label: string
  base_size: number
}

export interface SavedDesignComparisonGroup {
  source: "gender" | "age" | "classification"
  question?: string | null
  title: string
  segments: SavedDesignComparisonSegment[]
}

export interface SavedDesignComparison {
  source: "overall" | "gender" | "age" | "classification" | "multiple"
  question?: string | null
  metric?: string | null
  segments: SavedDesignComparisonSegment[]
  groups?: SavedDesignComparisonGroup[]
  audience?: {
    genders?: string[]
    age_groups?: string[]
    classification_filters?: Record<string, string[]>
  } | null
}

export interface SavedDesignConfigurationPayload {
  metric: DesignMetric
  study_type: StudyType
  design_type?: SavedDesignType
  segment?: SavedDesignSegmentPayload
  comparison?: SavedDesignComparison | null
  selected_by_category: Record<string, string>
  selected_elements: Array<Record<string, any>>
  input_insights?: Record<string, Array<{ segment_id: string; label: string; value: number }>>
  show_layer_background?: boolean
  background_url?: string | null
  aspect_ratio?: string | null
  total_coefficient?: number
}

export interface SavedDesignPayload {
  id: string
  study_id: string
  created_by_id?: string | null
  name: string
  design_type: SavedDesignType
  study_type: StudyType
  metric: DesignMetric
  segment_label?: string | null
  selection_count: number
  total_coefficient?: number | null
  configuration: SavedDesignConfigurationPayload
  created_at: string
  updated_at: string
}

export interface DesignCategoryItemPayload {
  id: string
  saved_design_id: string
  name: string
  design_type: SavedDesignType
  study_type?: StudyType
  metric: DesignMetric
  segment_label?: string | null
  selection_count: number
  total_coefficient?: number | null
  position: number
  configuration?: SavedDesignConfigurationPayload
}

export interface DesignCategoryPayload {
  id: string
  study_id: string
  name: string
  position: number
  created_at: string
  updated_at: string
  items: DesignCategoryItemPayload[]
}

export interface DesignCategoryAssignPayload {
  category_id?: string
  category_name?: string
  saved_design_ids?: string[]
  design?: {
    name: string
    design_type: SavedDesignType
    configuration: SavedDesignConfigurationPayload
  }
}

export interface DesignCategoryAssignResult {
  category: DesignCategoryPayload
  created_design?: SavedDesignPayload | null
}

export interface UploadImageResult {
  secure_url: string
  public_id: string
  index: number
}

export interface UploadImagesResponse {
  results: UploadImageResult[]
  errors: any[]
}

// ---------------- Auth utils (centralized refresh + fetch wrapper) ----------------
function readTokens(): { access_token?: string; refresh_token?: string; token_type?: string } | null {
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem('tokens') : null
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function writeTokens(tokens: any) {
  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem('tokens', JSON.stringify(tokens))
    }
  } catch {
    // no-op
  }
}

function clearTokensAndRedirect() {
  try {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('tokens')
      localStorage.removeItem('user')
      // Force navigation to login
      window.location.replace('/login')
    }
  } catch {
    // no-op
  }
}

// Helper: Safely strip surrounding quotes from an ID (common if retrieved from JSON-stringified storage)
export function normalizeStudyId(studyId: string): string {
  if (!studyId) return studyId
  let id = studyId.trim()
  if (id.startsWith('"') && id.endsWith('"')) {
    id = id.slice(1, -1)
  }
  return id
}

// Return a safe no-content response to avoid UI error flashes while redirecting
function makeNoContentResponse(): Response {
  return new Response(null, { status: 204, statusText: 'No Content' })
}

async function refreshTokens(): Promise<boolean> {
  try {
    const tokens = readTokens()
    const refresh_token = tokens?.refresh_token
    if (!refresh_token) return false

    const res = await fetch(`${API_BASE_URL}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token }),
    })
    if (!res.ok) return false
    const data = await res.json().catch(() => null)
    if (!data) return false
    // expect { access_token, refresh_token?, token_type? }
    const newTokens = {
      access_token: data.access_token || tokens?.access_token,
      refresh_token: data.refresh_token || tokens?.refresh_token,
      token_type: data.token_type || 'Bearer',
    }
    writeTokens(newTokens)
    return true
  } catch {
    return false
  }
}

export async function fetchWithAuth(input: RequestInfo | URL, init: RequestInit = {}, retry = true): Promise<Response> {
  const shareToken = getAnalyticsShareToken()
  if (shareToken) {
    const headers = new Headers(init.headers || {})
    headers.set(ANALYTICS_SHARE_HEADER, shareToken)
    const res = await fetch(input, { ...init, headers })
    if (res.status === 401 || res.status === 403) {
      try {
        const data = await res.clone().json()
        if (isShareRevokedDetail(data?.detail)) {
          emitAnalyticsShareRevoked(
            typeof data?.detail === "string" ? data.detail : SHARE_REVOKED_MESSAGE
          )
        }
      } catch {
        // Leave non-revoked 401/403 to the caller; do not send guests to login.
      }
    }
    return res
  }

  const tokens = readTokens()
  const authHeader = tokens?.access_token ? { Authorization: `Bearer ${tokens.access_token}` } : {}
  const headers = new Headers(init.headers || {})
  Object.entries(authHeader).forEach(([k, v]) => headers.set(k, String(v)))

  const res = await fetch(input, { ...init, headers })
  if (res.status === 401) {
    if (!retry) {
      // On final 401, clear tokens and redirect client-side
      clearTokensAndRedirect()
      // Return a no-op response to prevent downstream error UI from flashing
      return makeNoContentResponse()
    }
    const ok = await refreshTokens()
    if (!ok) {
      clearTokensAndRedirect()
      // Return a no-op response to prevent downstream error UI from flashing
      return makeNoContentResponse()
    }
    const tokens2 = readTokens()
    const headers2 = new Headers(init.headers || {})
    if (tokens2?.access_token) headers2.set('Authorization', `Bearer ${tokens2.access_token}`)
    const res2 = await fetch(input, { ...init, headers: headers2 })
    if (res2.status === 401 || res2.status === 403) {
      clearTokensAndRedirect()
      // Return a no-op response to prevent downstream error UI from flashing
      return makeNoContentResponse()
    }
    return res2
  }
  return res
}

// Upload one or multiple files and get back URLs from the server
export async function uploadImages(files: File[] | FileList): Promise<UploadImageResult[]> {
  const list: File[] = Array.from(files as any)
  if (list.length === 0) return []
  const form = new FormData()
  list.forEach((file) => form.append("files", file))

  // NOTE: do not set Content-Type for multipart; browser will set boundary
  const res = await fetchWithAuth(`${API_BASE_URL}/uploads/images`, {
    method: "POST",
    body: form,
  })

  if (!res.ok) {
    const text = await res.text().catch(() => "")
    throw new Error(`Image upload failed (${res.status}): ${text}`)
  }

  const data = (await res.json()) as UploadImagesResponse
  return data.results || []
}

// Legacy path: stream the file through the API (API relays it to Azure).
// Kept as a fallback for when the direct-upload endpoints are unavailable.
async function uploadSingleVideo(file: File): Promise<UploadImageResult> {
  const form = new FormData()
  form.append("files", file)
  const res = await fetchWithAuth(`${API_BASE_URL}/uploads/videos`, {
    method: "POST",
    body: form,
  })
  if (!res.ok) {
    const text = await res.text().catch(() => "")
    throw new Error(`Video upload failed (${res.status}): ${text}`)
  }
  const data = (await res.json()) as UploadImagesResponse
  const result = (data.results || [])[0]
  if (!result) {
    const failed = (data.errors || []).map((err) => err.error).filter(Boolean)
    throw new Error(failed[0] || "Video upload failed")
  }
  return result
}

interface VideoUploadSas {
  upload_url: string
  public_url: string
  public_id: string
  content_type: string
}

// PUT the file straight to Azure Blob using a SAS URL, with progress events.
function putBlobWithProgress(
  url: string,
  file: File,
  contentType: string,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", url, true)
    xhr.setRequestHeader("x-ms-blob-type", "BlockBlob")
    xhr.setRequestHeader("x-ms-blob-content-type", contentType)
    if (onProgress && xhr.upload) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded / e.total)
      }
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else reject(new Error(`Blob upload failed (${xhr.status})`))
    }
    xhr.onerror = () => reject(new Error("Blob upload network error"))
    xhr.ontimeout = () => reject(new Error("Blob upload timed out"))
    xhr.send(file)
  })
}

// Direct-to-Azure upload: ask the API for a SAS, PUT the file to Blob, then
// register the asset so its HLS encode is queued. Removes the API relay hop,
// so large videos upload far faster. Falls back to the legacy path when the
// SAS endpoints are not deployed yet.
async function uploadSingleVideoDirect(
  file: File,
  index: number,
  onProgress?: (fraction: number) => void,
): Promise<UploadImageResult> {
  let sas: VideoUploadSas
  try {
    const sasRes = await fetchWithAuth(`${API_BASE_URL}/uploads/videos/sas`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, size: file.size }),
    })
    if (sasRes.status === 404 || sasRes.status === 405) {
      // Older API without the direct-upload endpoints.
      return { ...(await uploadSingleVideo(file)), index }
    }
    if (!sasRes.ok) {
      const text = await sasRes.text().catch(() => "")
      throw new Error(`Could not start upload (${sasRes.status}): ${text}`)
    }
    sas = (await sasRes.json()) as VideoUploadSas
  } catch (e) {
    // Network failure reaching the SAS endpoint: fall back to the legacy path.
    return { ...(await uploadSingleVideo(file)), index }
  }

  try {
    await putBlobWithProgress(sas.upload_url, file, sas.content_type, onProgress)
  } catch {
    // Direct PUT failed (e.g. storage CORS not allowing this origin). Fall back
    // to the legacy relay path so the upload still succeeds, just slower.
    return { ...(await uploadSingleVideo(file)), index }
  }

  const compRes = await fetchWithAuth(`${API_BASE_URL}/uploads/videos/complete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ public_id: sas.public_id }),
  })
  if (!compRes.ok) {
    const text = await compRes.text().catch(() => "")
    throw new Error(`Video upload finalize failed (${compRes.status}): ${text}`)
  }
  const data = (await compRes.json()) as { result?: UploadImageResult }
  if (!data.result) throw new Error("Video upload failed")
  return { ...data.result, index }
}

export async function uploadVideos(files: File[] | FileList): Promise<UploadImageResult[]> {
  const list: File[] = Array.from(files as any)
  if (list.length === 0) return []

  // Upload videos as separate parallel requests (bounded concurrency) so that
  // multiple large files transfer simultaneously over different connections
  // instead of streaming one big multipart body sequentially. Order preserved.
  const CONCURRENCY = 3
  const results: UploadImageResult[] = new Array(list.length)
  let nextIndex = 0
  let firstError: unknown = null

  const worker = async () => {
    while (true) {
      const i = nextIndex++
      if (i >= list.length) break
      try {
        results[i] = await uploadSingleVideoDirect(list[i], i)
      } catch (e) {
        if (!firstError) firstError = e
        return
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, () => worker()))

  if (firstError) throw firstError
  return results
}

// Create a new study using the backend API contract
export async function createStudy(payload: CreateStudyPayload): Promise<{ id: string } & any> {
  // Inject project_id from URL if missing
  if (!payload.project_id && typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search)
    const projId = params.get('proj_id')
    if (projId) payload.project_id = projId
  }

  const res = await fetchWithAuth(`${API_BASE_URL}/studies`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })

  // console.log('Response status:', res.status, res.statusText)
  const data = await res.json().catch(() => ({}))
  // console.log('Response data:', data)

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || `Create study failed (${res.status})`
    // console.log('=== STUDY CREATION FAILED ===')
    // console.log('Error message:', msg)
    // console.log('Full error data:', data)
    // console.log('Response status:', res.status)
    // console.log('Response text:', await res.text().catch(() => 'Could not read response text'))
    throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg))
  }

  // console.log('=== STUDY CREATION SUCCESS ===')
  // console.log('Created study:', data)
  return data
}

// Create a new study from localStorage data (uses already uploaded images)
export async function createStudyFromLocalStorage(): Promise<{ id: string } & any> {
  const payload = buildStudyPayloadFromLocalStorage()
  // console.log('=== STUDY LAUNCH PAYLOAD ===')
  // console.log('Full payload being sent to /studies:', JSON.stringify(payload, null, 2))
  // console.log('Payload summary:', {
  //   title: payload.title,
  //   study_type: payload.study_type,
  //   elements_count: payload.elements?.length || 0,
  //   study_layers_count: payload.study_layers?.length || 0,
  //   classification_questions_count: payload.classification_questions?.length || 0, // NEW
  //   audience_respondents: payload.audience_segmentation?.number_of_respondents
  // })
  // console.log('=== END STUDY LAUNCH PAYLOAD ===')
  return createStudy(payload)
}

// Helper: Safely read JSON from localStorage
function get<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback
  try {
    const v = localStorage.getItem(key)
    return v ? (JSON.parse(v) as T) : fallback
  } catch {
    return fallback
  }
}

export function buildClassificationQuestionsPayloadFromLocalStorage(
  override?: { storageKey: "cs_step4" | "cs_step6_optional_classification"; questions: any[] }
): ClassificationQuestionPayload[] {
  const regularQuestions = override?.storageKey === "cs_step4"
    ? override.questions
    : get<any[]>("cs_step4", [])
  const optionalQuestions = override?.storageKey === "cs_step6_optional_classification"
    ? override.questions
    : get<any[]>("cs_step6_optional_classification", [])

  const build = (questions: any[], optional: boolean, orderOffset: number) =>
    questions
      .filter((q: any) => q.title && q.title.trim().length > 0)
      .map((q: any, idx: number) => {
        const validOptions = q.options?.filter((opt: any) => opt.text && opt.text.trim().length > 0) || []
        const order = orderOffset + idx + 1

        return {
          question_id: normalizeClassificationId(q.question_id || q.id, optional ? `O${idx + 1}` : `Q${idx + 1}`),
          question_text: q.title || "",
          question_type: "multiple_choice",
          is_required: q.required !== false,
          order,
          answer_options: validOptions.map((option: any, optIdx: number) => {
            const answerOption: AnswerOptionPayload = {
              id: normalizeClassificationId(option.id || option.option_id, String.fromCharCode(65 + optIdx)),
              text: option.text || "",
              order: optIdx + 1,
            }
            const limit = Number(option.max_respondents)
            if (!optional && Number.isInteger(limit) && limit >= 1) {
              answerOption.max_respondents = limit
            }
            return answerOption
          }),
          optional_classification_question: optional,
          config: optional ? { optional_classification_question: true } : {}
        }
      })

  const regular = build(regularQuestions, false, 0)
  const optional = build(optionalQuestions, true, regular.length)
  return [...regular, ...optional]
}

// Build a CreateStudyPayload from data we persisted across steps
export function buildStudyPayloadFromLocalStorage(): CreateStudyPayload {
  // console.log('=== BUILDING STUDY PAYLOAD FROM LOCALSTORAGE ===')

  const s1 = get("cs_step1", { title: "", description: "", language: "ENGLISH", agree: false }) as any
  const s2 = get("cs_step2", { type: "grid", mainQuestion: "", orientationText: "" }) as any
  const s3 = get("cs_step3", { minValue: 1, maxValue: 5, minLabel: "", maxLabel: "", middleLabel: "" }) as any
  const grid = get<any[]>("cs_step5_grid", [])
  const video = get<any[]>("cs_step5_video", [])
  const text = get<any[]>("cs_step5_text", []) // NEW: Get text study data
  const hybridGrid = get<any[]>("cs_step5_hybrid_grid", []) // NEW: Get hybrid grid data
  const hybridText = get<any[]>("cs_step5_hybrid_text", []) // NEW: Get hybrid text data
  const layer = get<any[]>("cs_step5_layer", [])
  const layerBackground = get<any | null>("cs_step5_layer_background", null)
  const s6 = get("cs_step6", { respondents: 0, countries: [], genderMale: 0, genderFemale: 0, ageSelections: {} }) as any
  const classificationQuestions = get<any[]>("cs_step4", []) // Get classification questions from localStorage
  const optionalClassificationQuestions = get<any[]>("cs_step6_optional_classification", [])
  const phaseOrder = get<("grid" | "text")[]>("cs_step5_hybrid_phase_order", ["grid", "text"])

  // console.log('Step 1 data:', s1)
  // console.log('Step 2 data:', s2)
  // console.log('Step 3 data:', s3)
  // console.log('Step 5 Grid data:', grid)
  // console.log('Step 5 Layer data:', layer)
  // console.log('Step 6 data:', s6)
  // console.log('Classification questions data:', classificationQuestions) // NEW

  const language = (s1.language || "en").toString().toLowerCase().startsWith("en") ? "en" : s1.language || "en"

  // Upload images and get URLs
  let elements: ElementPayload[] = []
  let study_layers: StudyLayerPayload[] = []
  let categories: CategoryPayload[] = []

  // Normalize study type to ensure consistent comparison (handle "Text", "text", "Grid", "grid")
  const rawType = s2.type || "grid"
  const normalizedType = rawType.toLowerCase()

  if (normalizedType === "grid" || normalizedType === "text" || normalizedType === "hybrid" || normalizedType === "video") {
    // Grid/Text/Hybrid/Video mode: check if using new category format or legacy format
    const isHybrid = normalizedType === "hybrid"

    const buildElements = (sourceData: any[], typeSuffix: "grid" | "text" | "video") => {
      const isTextMode = typeSuffix === "text"
      const mediaType = typeSuffix === "video" ? "video" : "image"
      const isCategoryFormat = sourceData.length > 0 && sourceData[0].title && sourceData[0].elements

      let localCategories: CategoryPayload[] = []
      let localElements: ElementPayload[] = []

      if (isCategoryFormat) {
        localCategories = sourceData.map((category: any, catIdx: number) => ({
          category_id: String(category.id || `C_${typeSuffix}_${catIdx + 1}`),
          name: String(category.title || `Category ${catIdx + 1}`),
          order: catIdx,
          phase_type: typeSuffix, // Set phase type based on the phase being built
        }))

        localElements = sourceData
          .flatMap((category: any, catIdx: number) => {
            return (category.elements || [])
              .filter((e: any) => isTextMode ? (e?.name && e.name.trim()) : Boolean(e?.secureUrl))
              .map((e: any, idx: number) => ({
                element_id: String(e.id || crypto.randomUUID?.() || `E_${typeSuffix}_${idx + 1}`),
                name: e.name || `Element ${idx + 1}`,
                description: e.description || "",
                element_type: isTextMode ? "text" : mediaType,
                content: isTextMode ? e.name : e.secureUrl,
                alt_text: e.name || `Element ${idx + 1}`,
                category_id: String(category.id || `C_${typeSuffix}_${catIdx + 1}`),
              }))
          })
      } else {
        localElements = sourceData
          .filter(e => isTextMode ? (e.name && e.name.trim()) : e.secureUrl)
          .map((item, idx) => ({
            element_id: String(item.id || crypto.randomUUID?.() || `E_${typeSuffix}_${idx + 1}`),
            name: item.name || `Element ${idx + 1}`,
            description: item.description || "",
            element_type: isTextMode ? "text" : mediaType,
            content: isTextMode ? item.name : item.secureUrl,
            alt_text: item.name || `Element ${idx + 1}`,
            category_id: `default-category-${typeSuffix}`,
          }))
      }
      return { categories: localCategories, elements: localElements }
    }

    if (isHybrid) {
      const gridResult = buildElements(hybridGrid, "grid")
      const textResult = buildElements(hybridText, "text")
      categories = [...gridResult.categories, ...textResult.categories]
      elements = [...gridResult.elements, ...textResult.elements]
    } else {
      const sourceData = normalizedType === "text" ? text : normalizedType === "video" ? video : grid
      const result = buildElements(sourceData, normalizedType as "grid" | "text" | "video")
      categories = result.categories
      elements = result.elements
    }
  } else {
    // For layer mode: use secure URLs directly (images already uploaded)
    // Background image is sent only as background_image_url, not as a study layer
    const userLayers = layer.map((l: any, layerIdx: number) => {
      const imageObjects = l.images?.filter((img: any) => img.secureUrl || img.sourceType === 'text').map((img: any, imgIdx: number) => {
        // console.log(`Layer ${layerIdx} Image ${imgIdx}:`, { id: img.id, name: img.name, secureUrl: img.secureUrl })
        const imageObj: any = {
          image_id: img.id || crypto.randomUUID?.() || Math.random().toString(36).slice(2),
          name: img.name || `Image ${imgIdx + 1}`,
          url: img.secureUrl,
          alt_text: img.name || `Image ${imgIdx + 1}`,
          order: imgIdx,
          ...(typeof img.x === 'number' ? { x: img.x } : {}),
          ...(typeof img.y === 'number' ? { y: img.y } : {}),
          ...(typeof img.width === 'number' ? { width: img.width } : {}),
          ...(typeof img.height === 'number' ? { height: img.height } : {}),
          config: {}, // Initialize as empty object
        }

        // Include text properties if this is a text layer - add them at image level AND in config
        if (img.sourceType === 'text' || l.layer_type === 'text') {
          // Add properties at image level
          if (img.htmlContent) imageObj.html_content = img.htmlContent
          if (img.textContent) imageObj.text_content = img.textContent
          if (img.textColor) imageObj.text_color = img.textColor
          if (img.textWeight) imageObj.text_weight = img.textWeight
          if (typeof img.textSize === 'number') imageObj.text_size = img.textSize
          if (img.textFont) imageObj.text_font = img.textFont
          if (img.textBackgroundColor) imageObj.text_background_color = img.textBackgroundColor
          if (typeof img.textBackgroundRadius === 'number') imageObj.text_background_radius = img.textBackgroundRadius
          if (img.textStrokeColor) imageObj.text_stroke_color = img.textStrokeColor
          if (typeof img.textStrokeWidth === 'number') imageObj.text_stroke_width = img.textStrokeWidth
          if (typeof img.textLetterSpacing === 'number') imageObj.text_letter_spacing = img.textLetterSpacing
          if (img.textShadowColor) imageObj.text_shadow_color = img.textShadowColor
          if (typeof img.textShadowBlur === 'number') imageObj.text_shadow_blur = img.textShadowBlur
          if (typeof img.textShadowOffsetX === 'number') imageObj.text_shadow_offset_x = img.textShadowOffsetX
          if (typeof img.textShadowOffsetY === 'number') imageObj.text_shadow_offset_y = img.textShadowOffsetY
          if (img.textFontStyle) imageObj.text_font_style = img.textFontStyle
          if (img.textDecoration) imageObj.text_decoration = img.textDecoration
          if (img.textAlign) imageObj.text_align = img.textAlign
          if (typeof img.textOpacity === 'number') imageObj.text_opacity = img.textOpacity
          if (typeof img.textRotation === 'number') imageObj.text_rotation = img.textRotation

          // Also add config object for backward compatibility
          imageObj.config = {
            text_content: img.textContent || img.htmlContent || '',
            ...(img.htmlContent ? { html_content: img.htmlContent } : {}),
            ...(img.textColor ? { text_color: img.textColor } : {}),
            ...(img.textWeight ? { text_weight: img.textWeight } : {}),
            ...(typeof img.textSize === 'number' ? { text_size: img.textSize } : {}),
            ...(img.textFont ? { text_font: img.textFont } : {}),
            ...(img.textBackgroundColor ? { text_background_color: img.textBackgroundColor } : {}),
            ...(typeof img.textBackgroundRadius === 'number' ? { text_background_radius: img.textBackgroundRadius } : {}),
            ...(img.textStrokeColor ? { text_stroke_color: img.textStrokeColor } : {}),
            ...(typeof img.textStrokeWidth === 'number' ? { text_stroke_width: img.textStrokeWidth } : {}),
            ...(typeof img.textLetterSpacing === 'number' ? { text_letter_spacing: img.textLetterSpacing } : {}),
            ...(img.textShadowColor ? { text_shadow_color: img.textShadowColor } : {}),
            ...(typeof img.textShadowBlur === 'number' ? { text_shadow_blur: img.textShadowBlur } : {}),
            ...(typeof img.textShadowOffsetX === 'number' ? { text_shadow_offset_x: img.textShadowOffsetX } : {}),
            ...(typeof img.textShadowOffsetY === 'number' ? { text_shadow_offset_y: img.textShadowOffsetY } : {}),
            ...(img.textFontStyle ? { text_font_style: img.textFontStyle } : {}),
            ...(img.textDecoration ? { text_decoration: img.textDecoration } : {}),
            ...(img.textAlign ? { text_align: img.textAlign } : {}),
            ...(typeof img.textOpacity === 'number' ? { text_opacity: img.textOpacity } : {}),
            ...(typeof img.textRotation === 'number' ? { text_rotation: img.textRotation } : {}),
            additionalProp1: {}
          }
        }

        return imageObj
      }) || []

      return {
        layer_id: l.id || crypto.randomUUID?.() || Math.random().toString(36).slice(2),
        name: l.name || `Layer ${layerIdx + 1}`,
        description: l.description || "",
        z_index: typeof l.z === "number" ? l.z : layerIdx,
        order: typeof l.z === "number" ? l.z : layerIdx,
        // PRIORITIZE explicitly saved layer transform
        ...(l.transform ? {
          transform: {
            x: l.transform.x || 0,
            y: l.transform.y || 0,
            width: l.transform.width || 100,
            height: l.transform.height || 100
          }
        } : (l.images && l.images.length > 0 ? {
          // Fallback to first image transform if no layer transform exists
          transform: {
            x: l.images[0].x || 0,
            y: l.images[0].y || 0,
            width: l.images[0].width || 100,
            height: l.images[0].height || 100
          }
        } : {})),
        images: imageObjects,
      }
    })
    study_layers = userLayers
  }

  // Build classification questions from localStorage (Step 4 format)
  const classification_questions = buildClassificationQuestionsPayloadFromLocalStorage()

  const gender_distribution: GenderDistributionPayload = {
    male: Number(s6.genderMale || 0),
    female: Number(s6.genderFemale || 0),
  }

  const age_distribution = buildAgeDistributionPayload(s6.ageSelections || {})

  const countries: string[] = Array.isArray(s6.countries) ? s6.countries : []
  const aspectRatioFromLS = (() => {
    try {
      const ar = localStorage.getItem('cs_step5_layer_preview_aspect')
      const map: Record<string, string> = { portrait: '9:16', landscape: '16:9', square: '1:1' }
      return ar && map[ar] ? map[ar] : undefined
    } catch { return undefined }
  })()

  const payload: CreateStudyPayload = {
    title: s1.title || "",
    background: s1.description || "",
    language,
    main_question: s2.mainQuestion || "",
    orientation_text: s2.orientationText || "",
    study_type: (s2.type as StudyType) || "grid",
    ...((() => {
      try {
        const map: Record<string, string> = { portrait: '9:16', landscape: '16:9', square: '1:1' }
        const arKey = localStorage.getItem('cs_step5_layer_preview_aspect')
        let value = arKey && map[arKey] ? map[arKey] : undefined
        if (!value) {
          const raw = localStorage.getItem('current_study_details')
          if (raw) {
            const cs = JSON.parse(raw)
            value = cs?.study_info?.aspect_ratio || cs?.metadata?.aspect_ratio || undefined
          }
        }
        return value ? { aspect_ratio: value } : {}
      } catch { return {} }
    })()),
    rating_scale: {
      min_value: Number(s3.minValue ?? 1),
      max_value: Number(s3.maxValue ?? 5),
      min_label: s3.minLabel || "",
      max_label: s3.maxLabel || "",
      middle_label: s3.middleLabel || "",
    },
    audience_segmentation: {
      number_of_respondents: Number(s6.respondents || 0),
      country: countries.join(", "),
      gender_distribution,
      age_distribution,
      ...(aspectRatioFromLS ? { aspect_ratio: aspectRatioFromLS } : {}),
      ...((() => {
        if (aspectRatioFromLS) return {}
        try {
          const raw = localStorage.getItem('current_study_details')
          if (!raw) return {}
          const cs = JSON.parse(raw)
          const value = cs?.study_info?.aspect_ratio || cs?.metadata?.aspect_ratio
          return value ? { aspect_ratio: value } : {}
        } catch { return {} }
      })()),
    },
    ...((normalizedType === 'text' || normalizedType === 'grid' || normalizedType === 'hybrid') ? { elements } : {}), // Include elements for grid, text, or hybrid
    ...(normalizedType === 'layer' ? { study_layers } : {}), // Only include study_layers for layer studies
    categories: categories.length > 0 ? categories : undefined, // NEW: Include categories if any
    phase_order: normalizedType === 'hybrid' ? (Array.isArray(phaseOrder) ? phaseOrder : [phaseOrder]) : undefined, // NEW: Include phase_order for hybrid
    classification_questions: classification_questions.length > 0 ? classification_questions : undefined, // NEW: Include classification questions if any
    background_image_url:
      normalizedType === 'layer'
        ? (layerBackground?.secureUrl || layerBackground?.previewUrl || null)
        : null,
    ...(normalizedType === 'layer' ? { design_constraints: designConstraintsToApiPayload(readDesignConstraintsFromLocalStorage()) } : {}),
    ...((() => {
      try {
        if (typeof window !== 'undefined') {
          const params = new URLSearchParams(window.location.search)
          const projId = params.get('proj_id')
          return projId ? { project_id: projId } : {}
        }
      } catch { }
      return {}
    })()),
    ...((() => {
      try {
        const keysRaw = typeof window !== 'undefined' ? localStorage.getItem('cs_step_keys') : null
        if (!keysRaw) return {}
        const parsed = JSON.parse(keysRaw)
        const keys = Array.isArray(parsed) ? parsed : (parsed?.keys ?? [])
        if (!Array.isArray(keys) || keys.length === 0) return {}
        const valid = keys.filter((k: any) => k && typeof k.name === 'string' && (k.name as string).trim().length > 0)
        if (valid.length === 0) return {}
        const out: { product_keys: typeof valid; product_id?: string } = { product_keys: valid }
        if (!Array.isArray(parsed) && parsed?.productId && String(parsed.productId).trim()) {
          out.product_id = String(parsed.productId).trim().slice(0, 100)
        }
        return out
      } catch { return {} }
    })())
  }

  console.log('Built elements:', elements)
  console.log('Built study_layers:', study_layers)
  console.log('Built categories:', categories)
  console.log('Built classification_questions:', classification_questions)
  console.log('Raw classification questions from localStorage:', classificationQuestions)
  console.log('Raw optional classification questions from localStorage:', optionalClassificationQuestions)
  console.log('Final payload structure:', {
    title: payload.title,
    study_type: payload.study_type,
    elements_count: payload.elements?.length || 0,
    study_layers_count: payload.study_layers?.length || 0,
    classification_questions_count: payload.classification_questions?.length || 0,
    has_rating_scale: !!payload.rating_scale,
    has_audience_segmentation: !!payload.audience_segmentation
  })
  console.log('=== END BUILDING STUDY PAYLOAD ===')

  return payload
}

function getAuthHeader(): Record<string, string> {
  try {
    if (typeof window === 'undefined') return {}
    // 1) Our app format { access_token, token_type }
    const raw = localStorage.getItem('tokens')
    if (raw) {
      try {
        const tokens = JSON.parse(raw)
        if (tokens?.access_token) {
          return { Authorization: `Bearer ${tokens.access_token}` }
        }
      } catch { }
    }
    // 2) Plain token strings under common keys
    const fallbacks = ['auth_token', 'token', 'healiora_access_token', 'access_token']
    for (const key of fallbacks) {
      const value = localStorage.getItem(key)
      if (value) return { Authorization: `Bearer ${value}` }
    }
    return {}
  } catch {
    return {}
  }
}

// -------- Task Generation --------
export interface TaskGenerationCategoryPayload {
  category_id: string
  name: string
  order: number
  phase_type?: "grid" | "text" | "video"
}

export interface TaskGenerationElementPayload {
  element_id: string
  name: string
  description: string
  element_type: "image" | "text" | "video"
  content: string
  alt_text: string
  category_id: string
}

export interface TaskGenerationPayload {
  study_id?: string
  last_step?: number
  title: string
  background: string
  language: string
  main_question: string
  orientation_text: string
  study_type: StudyType
  rating_scale: {
    min_value: number
    max_value: number
    min_label: string
    max_label: string
    middle_label: string
  }
  audience_segmentation: {
    number_of_respondents: number
    country: string
    gender_distribution: Record<string, number>
    age_distribution: Record<string, number>
  }
  categories?: TaskGenerationCategoryPayload[]
  elements?: TaskGenerationElementPayload[]
  study_layers?: any[]
  design_constraints?: Array<{
    id?: string
    name: string
    anchors: Array<{ layer_id: string; image_id: string }>
    blocked: Array<{ layer_id: string; image_id: string }>
    created_at?: number
  }>
  background_image_url?: string | null
  classification_questions?: Array<{
    question_id: string
    question_text: string
    question_type: string
    is_required: boolean
    order: number
    answer_options?: Array<{
      id: string
      text: string
      order?: number
    }>
  }>
  aspect_ratio?: string
  project_id?: string
  /** 0 or omitted = backend uses 1.5× element count. */
  tasks_per_respondent?: number
  phase_order?: ("grid" | "text" | "mix")[]
}

export interface ValidateDesignConstraintsResponse {
  feasible: boolean
  reason: string
  valid_row_variety: number
  required_row_variety: number
  tasks_per_respondent: number
  constraints_checked: number
  incompatible_pairs_count: number
  skipped_constraint_refs?: number
  row_universe_rank?: number
  required_rank?: number
  suggestions: string[]
}

export function buildTaskGenerationPayloadFromLocalStorage(): TaskGenerationPayload {
  const s2 = get("cs_step2", { type: "grid" }) as any
  const s6 = get("cs_step6", { respondents: 0, countries: [], genderMale: 0, genderFemale: 0, ageSelections: {} }) as any

  // Load appropriate Step 5 data based on study type
  const studyType = String(s2.type || "grid").toLowerCase()
  const isHybrid = studyType === 'hybrid'

  const grid = get<any[]>(
    isHybrid ? "cs_step5_hybrid_grid" : studyType === "video" ? "cs_step5_video" : "cs_step5_grid",
    []
  )
  const text = get<any[]>(isHybrid ? "cs_step5_hybrid_text" : "cs_step5_text", [])
  const layer = get<any[]>("cs_step5_layer", [])
  const layerBackground = get<any | null>("cs_step5_layer_background", null)
  const phaseOrder = get<("grid" | "text" | "mix")[]>("cs_step5_hybrid_phase_order", ["grid", "text"])
  // Try to read existing study id from localStorage.
  // The app sometimes stores a plain string or a JSON string — handle both.
  let existingStudyId = get<string | null>("cs_study_id", null)
  if (!existingStudyId) {
    try {
      const raw = localStorage.getItem('cs_study_id')
      if (raw) {
        try { existingStudyId = JSON.parse(raw) } catch { existingStudyId = raw }
      }
    } catch { }
  }

  console.log('Task generation payload builder - Step 2:', s2)
  console.log('Task generation payload builder - Grid:', grid)
  console.log('Task generation payload builder - Text:', text)
  console.log('Task generation payload builder - Layer:', layer)
  console.log('Task generation payload builder - Existing Study ID:', existingStudyId)
  console.log('Task generation payload builder - Raw localStorage cs_study_id:', localStorage.getItem('cs_study_id'))

  // Helper to ensure valid UUID format (8-4-4-4-12 hex chars)
  const ensureUUID = (id: string | undefined | null): string => {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    if (id && uuidRegex.test(id)) return id

    // If not a valid UUID, create a deterministic-ish one from the string
    if (id && id.length >= 32 && !id.includes('-')) {
      // Might be a non-hyphenated UUID (32 hex chars)
      const hexOnly = id.toLowerCase().replace(/[^0-9a-f]/g, '0').padEnd(32, '0')
      return `${hexOnly.slice(0, 8)}-${hexOnly.slice(8, 12)}-${hexOnly.slice(12, 16)}-${hexOnly.slice(16, 20)}-${hexOnly.slice(20, 32)}`
    }

    // Generate a proper random UUID v4
    try {
      if (typeof window !== 'undefined') {
        if (window.crypto && (window.crypto as any).randomUUID) {
          return (window.crypto as any).randomUUID()
        }
        if (window.crypto) {
          // Fallback using getRandomValues if randomUUID is missing (older browsers)
          return ([1e7] as any + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, (c: any) =>
            (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)
          )
        }
      }
    } catch { }

    // Manual UUID v4 placeholder (hex only)
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      const r = Math.random() * 16 | 0, v = c == 'x' ? r : (r & 0x3 | 0x8)
      return v.toString(16)
    })
  }

  // Build audience segmentation
  const gender_distribution: Record<string, number> = {
    male: Number(s6.genderMale || 0),
    female: Number(s6.genderFemale || 0),
  }

  const age_distribution = buildAgeDistributionPayload(s6.ageSelections || {})

  const countries: string[] = Array.isArray(s6.countries) ? s6.countries : []

  // Build payload based on study type
  let elements: TaskGenerationElementPayload[] = []
  let categories: TaskGenerationCategoryPayload[] = []
  let study_layers: any[] = []

  const stype = s2.type as StudyType
  if (stype === "grid" || stype === "text" || stype === "hybrid" || stype === "video") {
    // Grid/Text/Hybrid mode: check if using new category format or legacy format
    const isHybrid = stype === "hybrid"

    const buildElementsForTaskGen = (sourceData: any[], typeSuffix: "grid" | "text" | "video") => {
      const isTextMode = typeSuffix === "text"
      const mediaType = typeSuffix === "video" ? "video" : "image"
      const isCategoryFormat = sourceData.length > 0 && sourceData[0].title && sourceData[0].elements

      let localCategories: TaskGenerationCategoryPayload[] = []
      let localElements: TaskGenerationElementPayload[] = []

      if (isCategoryFormat) {
        localCategories = sourceData.map((category: any, catIdx: number) => {
          const categoryId = ensureUUID(category.id)
          return {
            category_id: categoryId,
            name: String(category.title || `Category ${catIdx + 1}`),
            order: catIdx,
            phase_type: typeSuffix, // Set phase type for hybrid/consistency
          }
        })

        localElements = sourceData
          .flatMap((category: any, catIdx: number) => {
            const categoryId = ensureUUID(category.id)
            return (category.elements || [])
              .filter((e: any) => isTextMode ? Boolean(e?.name && e.name.trim()) : Boolean(e?.secureUrl))
              .map((e: any, elIdx: number) => ({
                element_id: ensureUUID(e.id),
                name: String(e.name || `Element ${elIdx + 1}`),
                description: String(e.description || ""),
                element_type: isTextMode ? "text" : mediaType,
                content: isTextMode ? String(e.name || "") : String(e.secureUrl),
                alt_text: String(e.name || `Element ${elIdx + 1}`),
                category_id: categoryId,
              }))
          })
      } else {
        const defaultCategoryId = ensureUUID(null) // Generate a valid UUID
        localCategories = [{
          category_id: defaultCategoryId,
          name: "Default Category",
          order: 0,
          phase_type: typeSuffix, // Set phase type for hybrid/consistency
        }]
        localElements = sourceData
          .filter((e) => isTextMode ? Boolean(e?.name && e.name.trim()) : Boolean(e?.secureUrl))
          .map((e, idx) => ({
            element_id: ensureUUID(e.id),
            name: String(e.name || `Element ${idx + 1}`),
            description: String(e.description || ""),
            element_type: isTextMode ? "text" : mediaType,
            content: isTextMode ? String(e.name || "") : String(e.secureUrl),
            alt_text: String(e.name || `Element ${idx + 1}`),
            category_id: defaultCategoryId,
          }))
      }
      return { categories: localCategories, elements: localElements }
    }

    if (isHybrid) {
      const gridResult = buildElementsForTaskGen(grid, "grid")
      const textResult = buildElementsForTaskGen(text, "text")
      categories = [...gridResult.categories, ...textResult.categories]
      elements = [...gridResult.elements, ...textResult.elements]
    } else {
      const sourceData = stype === "text" ? text : grid
      const result = buildElementsForTaskGen(sourceData, stype as "grid" | "text" | "video")
      categories = result.categories
      elements = result.elements
    }
  } else {
    // Build study_layers (background image is sent as background_image_url only, not as a layer)
    const userLayers = layer.map((l: any, layerIdx: number) => {
      const imageObjects = l.images?.filter((img: any) => img.secureUrl || img.sourceType === 'text').map((img: any, imgIdx: number) => {
        const imageObj: any = {
          image_id: img.id || crypto.randomUUID?.() || Math.random().toString(36).slice(2),
          name: img.name || `Image ${imgIdx + 1}`,
          url: img.secureUrl,
          alt_text: img.name || `Image ${imgIdx + 1}`,
          order: imgIdx,
          ...(typeof img.x === 'number' ? { x: img.x } : {}),
          ...(typeof img.y === 'number' ? { y: img.y } : {}),
          ...(typeof img.width === 'number' ? { width: img.width } : {}),
          ...(typeof img.height === 'number' ? { height: img.height } : {}),
          config: {},
        }

        // Include text properties if this is a text layer - add them at image level AND in config
        if (img.sourceType === 'text' || l.layer_type === 'text') {
          // Add properties at image level
          if (img.htmlContent) imageObj.html_content = img.htmlContent
          if (img.textContent) imageObj.text_content = img.textContent
          if (img.textColor) imageObj.text_color = img.textColor
          if (img.textWeight) imageObj.text_weight = img.textWeight
          if (typeof img.textSize === 'number') imageObj.text_size = img.textSize
          if (img.textFont) imageObj.text_font = img.textFont
          if (img.textBackgroundColor) imageObj.text_background_color = img.textBackgroundColor
          if (typeof img.textBackgroundRadius === 'number') imageObj.text_background_radius = img.textBackgroundRadius
          if (img.textStrokeColor) imageObj.text_stroke_color = img.textStrokeColor
          if (typeof img.textStrokeWidth === 'number') imageObj.text_stroke_width = img.textStrokeWidth
          if (typeof img.textLetterSpacing === 'number') imageObj.text_letter_spacing = img.textLetterSpacing
          if (img.textShadowColor) imageObj.text_shadow_color = img.textShadowColor
          if (typeof img.textShadowBlur === 'number') imageObj.text_shadow_blur = img.textShadowBlur
          if (typeof img.textShadowOffsetX === 'number') imageObj.text_shadow_offset_x = img.textShadowOffsetX
          if (typeof img.textShadowOffsetY === 'number') imageObj.text_shadow_offset_y = img.textShadowOffsetY
          if (img.textFontStyle) imageObj.text_font_style = img.textFontStyle
          if (img.textDecoration) imageObj.text_decoration = img.textDecoration
          if (img.textAlign) imageObj.text_align = img.textAlign
          if (typeof img.textOpacity === 'number') imageObj.text_opacity = img.textOpacity
          if (typeof img.textRotation === 'number') imageObj.text_rotation = img.textRotation

          // Also add config object for backward compatibility
          imageObj.config = {
            text_content: img.textContent || img.htmlContent || '',
            ...(img.htmlContent ? { html_content: img.htmlContent } : {}),
            ...(img.textColor ? { text_color: img.textColor } : {}),
            ...(img.textWeight ? { text_weight: img.textWeight } : {}),
            ...(typeof img.textSize === 'number' ? { text_size: img.textSize } : {}),
            ...(img.textFont ? { text_font: img.textFont } : {}),
            ...(img.textBackgroundColor ? { text_background_color: img.textBackgroundColor } : {}),
            ...(typeof img.textBackgroundRadius === 'number' ? { text_background_radius: img.textBackgroundRadius } : {}),
            ...(img.textStrokeColor ? { text_stroke_color: img.textStrokeColor } : {}),
            ...(typeof img.textStrokeWidth === 'number' ? { text_stroke_width: img.textStrokeWidth } : {}),
            ...(typeof img.textLetterSpacing === 'number' ? { text_letter_spacing: img.textLetterSpacing } : {}),
            ...(img.textShadowColor ? { text_shadow_color: img.textShadowColor } : {}),
            ...(typeof img.textShadowBlur === 'number' ? { text_shadow_blur: img.textShadowBlur } : {}),
            ...(typeof img.textShadowOffsetX === 'number' ? { text_shadow_offset_x: img.textShadowOffsetX } : {}),
            ...(typeof img.textShadowOffsetY === 'number' ? { text_shadow_offset_y: img.textShadowOffsetY } : {}),
            ...(img.textFontStyle ? { text_font_style: img.textFontStyle } : {}),
            ...(img.textDecoration ? { text_decoration: img.textDecoration } : {}),
            ...(img.textAlign ? { text_align: img.textAlign } : {}),
            ...(typeof img.textOpacity === 'number' ? { text_opacity: img.textOpacity } : {}),
            ...(typeof img.textRotation === 'number' ? { text_rotation: img.textRotation } : {}),
            additionalProp1: {}
          }
        }

        return imageObj
      }) || []
      // Build transform: prioritize stored layer transform, fallback to first image
      const transform = l.transform ? {
        x: typeof l.transform.x === 'number' ? l.transform.x : 0,
        y: typeof l.transform.y === 'number' ? l.transform.y : 0,
        width: typeof l.transform.width === 'number' ? l.transform.width : 100,
        height: typeof l.transform.height === 'number' ? l.transform.height : 100,
      } : (() => {
        const first = Array.isArray(l.images) && l.images.length > 0 ? l.images[0] : null
        if (!first) return undefined
        return {
          x: typeof first.x === 'number' ? first.x : 10,
          y: typeof first.y === 'number' ? first.y : 10,
          width: typeof first.width === 'number' ? first.width : 80,
          height: typeof first.height === 'number' ? first.height : 80,
        }
      })()

      return {
        layer_id: l.id || crypto.randomUUID?.() || Math.random().toString(36).slice(2),
        name: l.name || `Layer ${layerIdx + 1}`,
        description: l.description || "",
        z_index: typeof l.z === "number" ? l.z : layerIdx,
        order: typeof l.z === "number" ? l.z : layerIdx,
        ...(transform ? { transform } : {}),
        images: imageObjects,
      }
    })
    study_layers = userLayers

  }

  // Get additional data from localStorage
  const s1 = get("cs_step1", { title: "", description: "", language: "ENGLISH" }) as any
  const s3 = get("cs_step3", { minValue: 1, maxValue: 5, minLabel: "", maxLabel: "", middleLabel: "" }) as any
  const language = (s1.language || "en").toString().toLowerCase().startsWith("en") ? "en" : s1.language || "en"
  const aspectRatioFromLS2 = (() => {
    try {
      const ar = localStorage.getItem('cs_step5_layer_preview_aspect')
      const map: Record<string, string> = { portrait: '9:16', landscape: '16:9', square: '1:1' }
      return ar && map[ar] ? map[ar] : undefined
    } catch { return undefined }
  })()

  // Build classification questions
  const classification_questions = buildClassificationQuestionsPayloadFromLocalStorage()

  const payload: TaskGenerationPayload = {
    ...(existingStudyId && { study_id: existingStudyId }),
    title: s1.title || "",
    background: s1.description || "",
    language,
    main_question: s2.mainQuestion || "",
    orientation_text: s2.orientationText || "",
    study_type: (['layer', 'text', 'hybrid', 'video'].includes(String(s2.type)) ? s2.type : 'grid') as StudyType,
    phase_order: (s2.type as StudyType) === 'hybrid' ? phaseOrder : undefined,
    rating_scale: {
      min_value: Number(s3.minValue ?? 1),
      max_value: Number(s3.maxValue ?? 5),
      min_label: s3.minLabel || "",
      max_label: s3.maxLabel || "",
      middle_label: s3.middleLabel || "",
    },
    audience_segmentation: {
      number_of_respondents: Math.max(1, Number(s6.respondents || 0)),
      country: countries.join(", "),
      gender_distribution,
      age_distribution,
      ...(aspectRatioFromLS2 ? { aspect_ratio: aspectRatioFromLS2 } : {}),
    },
    ...(categories.length > 0 && { categories }),
    ...(elements.length > 0 && { elements }),
    ...(study_layers.length > 0 && { study_layers }),
    ...((s2.type as StudyType) === 'layer' ? { design_constraints: designConstraintsToApiPayload(readDesignConstraintsFromLocalStorage()) } : {}),
    ...(classification_questions.length > 0 && { classification_questions }),
    ...((s2.type === 'hybrid') && { phase_order: Array.isArray(phaseOrder) ? phaseOrder : [phaseOrder] }),
    background_image_url:
      (s2.type as StudyType) === 'layer'
        ? (layerBackground?.secureUrl || layerBackground?.previewUrl
          ? String(layerBackground.secureUrl || layerBackground.previewUrl)
          : null)
        : null,
    ...((() => {
      try {
        const ar = localStorage.getItem('cs_step5_layer_preview_aspect')
        const map: Record<string, string> = { portrait: '9:16', landscape: '16:9', square: '1:1' }
        const value = ar && map[ar] ? map[ar] : undefined
        return value ? { aspect_ratio: value } : {}
      } catch { return {} }
    })()),
    ...((() => {
      try {
        if (typeof window !== 'undefined') {
          const params = new URLSearchParams(window.location.search)
          const projId = params.get('proj_id')
          return projId ? { project_id: projId } : {}
        }
      } catch { }
      return {}
    })())
  }

  console.log('Task generation payload:', payload)
  return payload
}

const PRECHECK_TIMEOUT_MS = 2000

export async function precheckTaskGeneration(payload: TaskGenerationPayload): Promise<TaskGenerationPrecheckResponse> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PRECHECK_TIMEOUT_MS)
  try {
    const res = await fetchWithAuth(`${API_BASE_URL}/studies/generate-tasks/precheck`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    const text = await res.text().catch(() => "")
    let data: any = {}
    try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }
    if (!res.ok) {
      const msg = (data && (data.detail || data.message)) || text || `Task precheck failed (${res.status})`
      throw Object.assign(new Error(typeof msg === "string" ? msg : JSON.stringify(msg)), { status: res.status, data })
    }
    return data as TaskGenerationPrecheckResponse
  } finally {
    clearTimeout(timer)
  }
}

export async function generateTasks(payload: TaskGenerationPayload): Promise<any> {
  console.log('=== TASK GENERATION API REQUEST ===')
  console.log('URL:', `${API_BASE_URL}/studies/generate-tasks`)
  console.log('Method: POST')
  console.log('Request Body:', JSON.stringify(payload, null, 2))
  console.log('Payload Summary:', {
    study_id: payload.study_id,
    title: payload.title,
    study_type: payload.study_type,
    language: payload.language,
    main_question: payload.main_question,
    rating_scale: payload.rating_scale,
    categories_count: payload.categories?.length || 0,
    elements_count: payload.elements?.length || 0,
    study_layers_count: payload.study_layers?.length || 0,
    design_constraints_count: payload.design_constraints?.length || 0,
    classification_questions_count: payload.classification_questions?.length || 0,
    respondents: payload.audience_segmentation?.number_of_respondents || 0,
    countries: payload.audience_segmentation?.country || 'N/A'
  })
  console.log('=== END TASK GENERATION REQUEST ===')

  const res = await fetchWithAuth(`${API_BASE_URL}/studies/generate-tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })

  console.log('=== TASK GENERATION API RESPONSE ===')
  console.log('Response Status:', res.status, res.statusText)

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  console.log('Response Data:', data)
  console.log('=== END TASK GENERATION RESPONSE ===')

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Generate tasks failed (${res.status})`
    console.log('=== TASK GENERATION ERROR ===')
    console.log('Error message:', msg)
    console.log('Full error data:', data)
    console.log('Response status:', res.status)
    console.log('=== END TASK GENERATION ERROR ===')
    // Surface full response for debugging callers
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }
  return data
}

export async function validateDesignConstraints(
  payload: TaskGenerationPayload
): Promise<ValidateDesignConstraintsResponse> {
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/validate-design-constraints`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Validate design constraints failed (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  return data as ValidateDesignConstraintsResponse
}

// Regenerate tasks for a specific study (after creation)
export async function regenerateTasksForStudy(studyId: string): Promise<any> {
  const cleanId = normalizeStudyId(studyId)
  console.log('=== HTTP REQUEST TO /studies/{id}/regenerate-tasks ===')
  console.log('URL:', `${API_BASE_URL}/studies/${cleanId}/regenerate-tasks`)

  // Build the same payload as generate tasks
  const taskGenerationPayload = buildTaskGenerationPayloadFromLocalStorage()
  console.log('Regenerate tasks payload:', JSON.stringify(taskGenerationPayload, null, 2))

  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/regenerate-tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(taskGenerationPayload),
  })
  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }
  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Regenerate tasks failed (${res.status})`
    // console.log('Regenerate tasks error:', msg, data)
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }
  console.log('Regenerate tasks success:', data)
  return data
}

// Background job status types
export interface JobStatus {
  job_id?: string
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'started' | 'cancelled'
  progress?: number
  message?: string
  error?: string
  created_at?: string
  updated_at?: string
}

// Check background job status
export async function getTaskGenerationStatus(jobId: string): Promise<JobStatus> {
  console.log('=== CHECKING TASK GENERATION STATUS ===')
  console.log('URL:', `${API_BASE_URL}/studies/generate-tasks/status/${jobId}`)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/generate-tasks/status/${jobId}`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json' },
  })
  const text = await res.text().catch(() => '')
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }
  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Check job status failed (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }
  console.log('Task generation status:', data)
  return data
}

const taskGenerationResultRequests = new Map<string, Promise<any>>()
const taskGenerationResultCache = new Map<string, { expiresAt: number; data: any }>()

export async function getTaskGenerationResult(
  jobId: string,
  options: { previewOnly?: boolean } = {}
): Promise<any> {
  const previewOnly = options.previewOnly ?? true
  const requestKey = `${jobId}:${previewOnly ? 'preview' : 'full'}`
  const cached = taskGenerationResultCache.get(requestKey)
  if (cached && cached.expiresAt > Date.now()) return cached.data

  const pending = taskGenerationResultRequests.get(requestKey)
  if (pending) return pending

  const resultUrl = `${API_BASE_URL}/studies/generate-tasks/result/${encodeURIComponent(jobId)}?preview_only=${previewOnly}`
  console.log('=== FETCHING TASK GENERATION RESULT ===')
  console.log('URL:', resultUrl)

  const request = (async () => {
    const res = await fetchWithAuth(resultUrl, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    })
    const text = await res.text().catch(() => '')
    let data: any = {}
    try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }
    if (!res.ok) {
      const msg = (data && (data.detail || data.message)) || text || `Fetch job result failed (${res.status})`
      throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
    }
    console.log('Task generation result:', data)
    // Multiple completion channels can fire together (jobs socket, dedicated
    // socket, visibility recovery). Reuse the completed preview briefly instead
    // of downloading and parsing it more than once.
    taskGenerationResultCache.set(requestKey, { expiresAt: Date.now() + 30_000, data })
    return data
  })()

  taskGenerationResultRequests.set(requestKey, request)
  try {
    return await request
  } finally {
    taskGenerationResultRequests.delete(requestKey)
  }
}

export async function cancelTaskGeneration(jobId: string): Promise<any> {
  console.log('=== CANCELLING TASK GENERATION JOB ===')
  console.log('URL:', `${API_BASE_URL}/studies/generate-tasks/cancel/${jobId}`)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/generate-tasks/cancel/${jobId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  })
  const text = await res.text().catch(() => '')
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }
  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Cancel job failed (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }
  console.log('Cancel response:', data)
  return data
}

// Poll job status with adaptive intervals - faster when close to completion
// Optional signal allows cancellation when component unmounts (stops lingering polling)
export async function pollJobStatus(
  jobId: string,
  onProgress?: (status: JobStatus) => void,
  baseIntervalDelay: number = 5000,
  signal?: AbortSignal
): Promise<JobStatus> {
  console.log(`🔄 Starting adaptive job polling for job ${jobId} (base interval: ${baseIntervalDelay}ms)`)

  let attempt = 1
  let lastProgress = 0

  const throwIfAborted = () => {
    if (signal?.aborted) {
      console.log('🛑 Polling aborted (component unmounted or navigation)')
      throw new DOMException('Aborted', 'AbortError')
    }
  }

  const waitWithAbort = (ms: number): Promise<void> =>
    new Promise((resolve, reject) => {
      const id = setTimeout(resolve, ms)
      if (signal) {
        signal.addEventListener('abort', () => {
          clearTimeout(id)
          reject(new DOMException('Aborted', 'AbortError'))
        }, { once: true })
      }
    })

  while (true) {
    throwIfAborted()
    try {
      const status = await getTaskGenerationStatus(jobId)
      const currentProgress = typeof status?.progress === 'number' ? status.progress : 0
      console.log(`📊 Job status (attempt ${attempt}):`, status.status, currentProgress ? `${currentProgress}%` : '')

      const action = resolveTaskGenerationUpdate(status)
      if (onProgress) {
        onProgress(presentTaskGenerationStatus(status))
      }

      if (action.kind === 'fetch-result') {
        console.log('✅ Job completed successfully')
        return status
      }

      if (action.kind === 'cancelled') {
        console.log('Job cancelled:', jobId)
        throw new Error(TASK_GENERATION_CANCELLED_MESSAGE)
      }

      if (action.kind === 'failed') {
        console.error('❌ Job failed:', action.error)
        const failure = new Error(action.error)
        ;(failure as Error & { taskGenerationTerminal?: boolean }).taskGenerationTerminal = true
        throw failure
      }

      // Adaptive polling: faster when progress is high. 90% is the save,
      // not completion, so the result is not requested here.
      let intervalDelay = baseIntervalDelay

      if (currentProgress >= 90) {
        intervalDelay = 5000
      }
      // If progress >= 80%, poll every 3 seconds
      else if (currentProgress >= 80) {
        intervalDelay = 3000
      }
      // Otherwise use base interval (5 seconds)

      lastProgress = currentProgress

      // Wait with adaptive delay before next check
      console.log(`⏳ Waiting ${intervalDelay}ms before next check...`)
      await waitWithAbort(intervalDelay)
      attempt++

    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      if ((error as { taskGenerationTerminal?: boolean })?.taskGenerationTerminal) throw error
      console.error(`❌ Error checking job status (attempt ${attempt}):`, error)

      // Wait before retry (use base interval for errors)
      console.log(`⏳ Retrying in ${baseIntervalDelay}ms...`)
      await waitWithAbort(baseIntervalDelay)
      attempt++
    }
  }
}

/**
 * Get WebSocket URL from API base URL.
 * Converts https:// to wss:// and http:// to ws://
 */
function getWebSocketUrl(): string | null {
  if (!API_BASE_URL) return null
  try {
    const url = new URL(API_BASE_URL)
    const wsProtocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    return `${wsProtocol}//${url.host}${url.pathname}`
  } catch {
    return null
  }
}

/**
 * Get access token from localStorage for WebSocket auth.
 */
function getAccessTokenForWS(): string | null {
  try {
    if (typeof window === 'undefined') return null
    const raw = localStorage.getItem('tokens')
    if (!raw) return null
    const tokens = JSON.parse(raw)
    return tokens?.access_token || null
  } catch {
    return null
  }
}

/**
 * Subscribe to task generation progress via WebSocket with fallback to polling.
 * Includes automatic reconnection on visibility change (tab focus) and exponential backoff.
 * 
 * @param jobId - The job ID to subscribe to
 * @param onProgress - Callback for progress updates (progress: 0-100, message: string)
 * @param onComplete - Callback when job completes successfully
 * @param onError - Callback when job fails
 * @param signal - Optional AbortSignal to cancel the subscription
 * @returns Unsubscribe function
 */
export function subscribeTaskGenerationStatus(
  jobId: string,
  onProgress: (status: JobStatus) => void,
  onComplete: () => void,
  onError: (error: string) => void,
  signal?: AbortSignal
): () => void {
  let stopped = false
  let ws: WebSocket | null = null
  let fallbackPolling = false
  let reconnectAttempts = 0
  let reconnectTimeout: ReturnType<typeof setTimeout> | null = null
  let lastMessageTime = Date.now()
  let healthCheckInterval: ReturnType<typeof setInterval> | null = null
  let jobCompleted = false // Track if job finished to prevent reconnection attempts
  const maxReconnectAttempts = 5
  const maxReconnectDelay = 30000 // 30 seconds max

  const cleanup = () => {
    stopped = true
    if (ws) {
      try { ws.close() } catch { /* ignore */ }
      ws = null
    }
    if (reconnectTimeout) {
      clearTimeout(reconnectTimeout)
      reconnectTimeout = null
    }
    if (healthCheckInterval) {
      clearInterval(healthCheckInterval)
      healthCheckInterval = null
    }
    // Remove visibility listener
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }

  // Handle visibility change - reconnect when tab becomes visible
  const handleVisibilityChange = () => {
    if (stopped || jobCompleted) return
    
    if (document.visibilityState === 'visible') {
      console.log('[WS] Tab became visible, checking connection...')
      
      // Check if WebSocket is still open and healthy
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        console.log('[WS] Connection lost while tab was hidden, reconnecting...')
        reconnectAttempts = 0 // Reset attempts on visibility change
        reconnectWebSocket()
      } else {
        // Connection seems open, but verify it's still working
        const timeSinceLastMessage = Date.now() - lastMessageTime
        if (timeSinceLastMessage > 60000) { // No message in 60 seconds
          console.log('[WS] Connection stale (no messages for 60s), reconnecting...')
          if (ws) {
            try { ws.close() } catch { /* ignore */ }
          }
          reconnectWebSocket()
        }
      }
    }
  }

  // Handle abort signal
  if (signal) {
    signal.addEventListener('abort', cleanup, { once: true })
  }

  // Add visibility change listener
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }

  const startPollingFallback = async () => {
    if (stopped || fallbackPolling || jobCompleted) return
    fallbackPolling = true
    console.log('[WS] Falling back to polling for job:', jobId)
    
    try {
      const finalStatus = await pollJobStatus(jobId, onProgress, 5000, signal)
      if (stopped) return
      
      if (finalStatus.status === 'completed') {
        jobCompleted = true
        onComplete()
      } else if (finalStatus.status === 'cancelled') {
        jobCompleted = true
        onError(TASK_GENERATION_CANCELLED_MESSAGE)
      } else if (finalStatus.status === 'failed') {
        jobCompleted = true
        onError(finalStatus.error || 'Job failed')
      }
    } catch (e) {
      if (stopped) return
      if (e instanceof DOMException && e.name === 'AbortError') return
      onError((e as Error).message || 'Polling failed')
    }
  }

  const reconnectWebSocket = () => {
    if (stopped || fallbackPolling || jobCompleted) return
    
    if (reconnectAttempts >= maxReconnectAttempts) {
      console.log('[WS] Max reconnect attempts reached, falling back to polling')
      startPollingFallback()
      return
    }

    // Exponential backoff: 1s, 2s, 4s, 8s, 16s (capped at maxReconnectDelay)
    const delay = Math.min(1000 * Math.pow(2, reconnectAttempts), maxReconnectDelay)
    reconnectAttempts++
    
    console.log(`[WS] Reconnecting in ${delay}ms (attempt ${reconnectAttempts}/${maxReconnectAttempts})`)
    
    reconnectTimeout = setTimeout(() => {
      if (!stopped && !fallbackPolling && !jobCompleted) {
        startWebSocket()
      }
    }, delay)
  }

  const startWebSocket = () => {
    if (stopped || jobCompleted) return

    const wsBaseUrl = getWebSocketUrl()
    const token = getAccessTokenForWS()

    if (!wsBaseUrl || !token) {
      console.log('[WS] No WebSocket URL or token, falling back to polling')
      startPollingFallback()
      return
    }

    try {
      const wsUrl = `${wsBaseUrl}/ws/task-generation/${encodeURIComponent(jobId)}?token=${encodeURIComponent(token)}`
      console.log('[WS] Connecting to:', wsUrl.replace(token, '***'))
      ws = new WebSocket(wsUrl)

      ws.onopen = () => {
        console.log('[WS] Connected for job:', jobId)
        reconnectAttempts = 0 // Reset on successful connection
        lastMessageTime = Date.now()
        
        // Start health check interval
        if (healthCheckInterval) clearInterval(healthCheckInterval)
        healthCheckInterval = setInterval(() => {
          if (stopped || jobCompleted) {
            if (healthCheckInterval) clearInterval(healthCheckInterval)
            return
          }
          
          const timeSinceLastMessage = Date.now() - lastMessageTime
          // If no message in 45 seconds and WebSocket appears open, it might be stale
          if (timeSinceLastMessage > 45000 && ws && ws.readyState === WebSocket.OPEN) {
            console.log('[WS] Connection appears stale, closing for reconnect...')
            try { ws.close() } catch { /* ignore */ }
          }
        }, 15000) // Check every 15 seconds
      }

      ws.onmessage = (ev) => {
        lastMessageTime = Date.now() // Track last message time
        
        try {
          const message = JSON.parse(ev.data)
          
          if (message.type === 'progress') {
            const presented = presentTaskGenerationStatus({
              status: 'processing',
              progress: message.progress,
              message: message.message,
            })
            onProgress({
              job_id: jobId,
              status: 'processing',
              progress: message.progress,
              message: presented.message || message.message,
            })
          } else if (message.type === 'completed') {
            console.log('[WS] Job completed:', jobId)
            jobCompleted = true
            onProgress({
              job_id: jobId,
              status: 'completed',
              progress: 100,
              message: message.message || 'Task generation completed'
            })
            onComplete()
            cleanup()
          } else if (message.type === 'cancelled') {
            console.log('[WS] Job cancelled:', jobId)
            jobCompleted = true
            onError(TASK_GENERATION_CANCELLED_MESSAGE)
            cleanup()
          } else if (message.type === 'failed') {
            console.log('[WS] Job failed:', jobId, message.error)
            jobCompleted = true
            onError(message.error || message.message || 'Job failed')
            cleanup()
          }
          // Ignore ping messages but they still update lastMessageTime
        } catch {
          // ignore parse errors
        }
      }

      ws.onerror = (e) => {
        console.log('[WS] Error:', e)
        // Don't cleanup immediately - let onclose handle reconnection
      }

      ws.onclose = (event) => {
        console.log('[WS] Connection closed:', event.code, event.reason)
        ws = null
        
        if (healthCheckInterval) {
          clearInterval(healthCheckInterval)
          healthCheckInterval = null
        }
        
        // Don't reconnect if:
        // - Already stopped/cleaned up
        // - Already using polling fallback
        // - Job completed/failed
        // - Normal close (code 1000)
        if (stopped || fallbackPolling || jobCompleted) return
        
        if (event.code === 1000) {
          // Normal close, don't reconnect
          return
        }
        
        // Try to reconnect with backoff
        reconnectWebSocket()
      }
    } catch (e) {
      console.error('[WS] Failed to create WebSocket:', e)
      reconnectWebSocket()
    }
  }

  // Start with WebSocket (preferred), will fall back automatically
  startWebSocket()

  return cleanup
}

// Enhanced task generation with background job support.
// Progress should use the shared user jobs WebSocket when available, with the
// dedicated task-generation WebSocket kept as a fallback for standalone callers.
export interface TaskGenerationJobHandlers {
  registerJob: (input: {
    jobId: string
    studyId: string
    studyTitle?: string
    jobKind: 'task_generation'
    status?: 'pending' | 'started' | 'processing' | 'completed' | 'failed' | 'cancelled'
    progress?: number
    message?: string
  }) => void
  watchJob: (
    jobId: string,
    callbacks: {
      onProgress?: (job: { jobId: string; progress: number; message?: string; status: string }) => void
      onComplete?: () => void
      onError?: (error: string) => void
    }
  ) => () => void
}

export async function generateTasksWithPolling(
  payload: TaskGenerationPayload,
  onProgress?: (status: JobStatus) => void,
  signal?: AbortSignal,
  jobHandlers?: TaskGenerationJobHandlers
): Promise<any> {
  console.log('=== TASK GENERATION WITH BACKGROUND JOB SUPPORT ===')

  // First, try the immediate generation
  try {
    const immediateResult = await generateTasks(payload)
    console.log('=== TASK GENERATION IMMEDIATE RESULT ===')
    try { console.log('Immediate result keys:', Object.keys(immediateResult || {})) } catch { }
    try { console.log('Immediate result.metadata:', (immediateResult as any)?.metadata) } catch { }
    // Extract job id from multiple possible locations (root, metadata, data)
    const jobId = (immediateResult as any)?.job_id
      || (immediateResult as any)?.metadata?.job_id
      || (immediateResult as any)?.data?.job_id
    console.log('Computed jobId:', jobId)

    // Check if the response indicates a background job was started
    const statusHint: string | undefined = (immediateResult as any)?.metadata?.status || (immediateResult as any)?.status
    if (jobId || (statusHint && ['started', 'pending', 'processing'].includes(statusHint))) {
      const effectiveJobId = String(jobId || (immediateResult as any)?.metadata?.job_id || (immediateResult as any)?.data?.job_id)

      // Store study_id immediately when background job starts (for page refresh resilience)
      const immediateStudyId = (immediateResult as any)?.study_id
        || (immediateResult as any)?.metadata?.study_id
        || (immediateResult as any)?.data?.study_id
      if (immediateStudyId) {
        console.log('[API] Storing study_id immediately when background job starts:', immediateStudyId)
        try {
          localStorage.setItem('cs_study_id', JSON.stringify(String(immediateStudyId)))
        } catch (storageError) {
          console.warn('Failed to store study_id immediately:', storageError)
        }
      }

      console.log('🔄 Background job started, using WebSocket for progress updates...')

      const studyIdForJob =
        String(
          immediateStudyId ||
            payload.study_id ||
            (immediateResult as any)?.study_id ||
            ''
        ) || 'unknown'

      if (jobHandlers) {
        jobHandlers.registerJob({
          jobId: effectiveJobId,
          studyId: studyIdForJob,
          jobKind: 'task_generation',
          status: 'processing',
          progress: 0,
          message: 'Task generation started',
        })
      }

      onProgress?.({
        job_id: effectiveJobId,
        status: 'processing',
        progress: 0,
        message: 'Task generation started',
      })

      return new Promise((resolve, reject) => {
        let settled = false
        let fetchingResult = false
        let unsubscribeProgress: (() => void) | null = null
        let resultRetry: number | null = null

        const stopResultRetry = () => {
          if (resultRetry !== null) window.clearTimeout(resultRetry)
          resultRetry = null
        }

        const failJob = (error: string) => {
          if (settled) return
          settled = true
          fetchingResult = false
          stopResultRetry()
          unsubscribeProgress?.()
          reject(new Error(error || 'Task generation failed.'))
        }

        const reportUpdate = (update: { status?: string; progress?: number; message?: string; error?: string }) => {
          const action = resolveTaskGenerationUpdate(update)
          if (action.kind === 'cancelled') {
            if (settled) return
            settled = true
            fetchingResult = false
            stopResultRetry()
            unsubscribeProgress?.()
            reject(new Error(TASK_GENERATION_CANCELLED_MESSAGE))
            return
          }
          if (action.kind === 'failed') {
            failJob(action.error)
            return
          }
          if (onProgress) {
            onProgress({
              job_id: effectiveJobId,
              status: (update.status || 'processing') as JobStatus['status'],
              progress: update.progress,
              message: action.kind === 'saving' ? action.message : update.message,
            })
          }
          if (action.kind === 'fetch-result') void completeJob()
        }

        // The result exists only after the job row is completed. A 400 while
        // the save is still open is not a failed generation.
        const completeJob = async () => {
          if (settled || fetchingResult) return
          fetchingResult = true
          try {
            console.log('🔄 Job completed, fetching final result...')
            const result = await getTaskGenerationResult(effectiveJobId)
            if (settled) return
            settled = true
            stopResultRetry()
            unsubscribeProgress?.()
            const studyId = result?.study_id || result?.metadata?.study_id
            if (studyId) {
              try {
                localStorage.setItem('cs_study_id', JSON.stringify(studyId))
              } catch {
                /* ignore */
              }
            }
            resolve(result)
          } catch (e) {
            fetchingResult = false
            if (settled) return
            if (isTaskResultNotReady(e)) {
              stopResultRetry()
              resultRetry = window.setTimeout(() => { void completeJob() }, 5000)
              return
            }
            const notReadyMessage = String((e as { message?: string }).message || "")
            if (/current status:\s*cancelled/i.test(notReadyMessage)) {
              if (settled) return
              settled = true
              stopResultRetry()
              unsubscribeProgress?.()
              reject(new Error(TASK_GENERATION_CANCELLED_MESSAGE))
              return
            }
            const err = e as { message?: string }
            failJob(err?.message || 'Task generation failed.')
          }
        }

        if (jobHandlers) {
          console.log('🔄 Using shared jobs WebSocket for task-generation progress...')
          unsubscribeProgress = jobHandlers.watchJob(effectiveJobId, {
            onProgress: (job) => {
              reportUpdate({
                status: job.status,
                progress: job.progress,
                message: job.message,
              })
            },
            onComplete: () => {
              void completeJob()
            },
            onError: (error) => {
              if (error === TASK_GENERATION_CANCELLED_MESSAGE) {
                if (settled) return
                settled = true
                fetchingResult = false
                stopResultRetry()
                unsubscribeProgress?.()
                reject(new Error(TASK_GENERATION_CANCELLED_MESSAGE))
                return
              }
              failJob(error)
            },
          })
        } else {
          unsubscribeProgress = subscribeTaskGenerationStatus(
            effectiveJobId,
            (status) => {
              reportUpdate(status)
            },
            () => {
              void completeJob()
            },
            failJob,
            signal
          )
        }

        if (signal) {
          signal.addEventListener(
            'abort',
            () => {
              stopResultRetry()
              unsubscribeProgress?.()
              if (!settled) {
                settled = true
                fetchingResult = false
                reject(new DOMException('Aborted', 'AbortError'))
              }
            },
            { once: true }
          )
        }
      })
    }

    // If no job_id, return immediate result
    return immediateResult

  } catch (error) {
    console.error('Task generation failed:', error)
    throw error
  }
}

// Study Management Types
export interface StudyDetails {
  id: string
  title: string
  background: string
  language: string
  main_question: string
  orientation_text: string
  study_type: StudyType
  background_image_url?: string | null
  aspect_ratio?: string
  last_step?: number // Added for resume functionality
  phase_order?: ("grid" | "text" | "mix")[] // NEW: Phase order for hybrid studies
  rating_scale: {
    min_value: number
    max_value: number
    min_label: string
    max_label: string
    middle_label?: string
  }
  audience_segmentation: {
    number_of_respondents: number
    country?: string
    gender_distribution?: {
      male: number
      female: number
    }
    age_distribution?: {
      [key: string]: number
    }
    aspect_ratio?: string
    screener_questions?: any[]
    quota_groups?: any[]
  }
  categories?: any[]
  elements: Array<ElementPayload & { id: string }>
  user_role?: string
  study_layers: Array<StudyLayerPayload & {
    id: string
    images: Array<{
      image_id: string
      name: string
      url: string
      alt_text: string
      order: number
      id: string
    }>
  }> | null
  classification_questions?: Array<ClassificationQuestionPayload & { id: string }>
  tasks?: Record<string, any[]>
  creator_id?: string
  status?: "draft" | "active" | "paused" | "completed"
  share_token?: string
  share_url?: string
  created_at?: string
  updated_at?: string
  launched_at?: string | null
  completed_at?: string | null
  total_responses?: number
  completed_responses?: number
  abandoned_responses?: number
  jobId?: string
  progress?: number
  startTime?: number
  toggle_shuffle?: boolean
  product_keys?: Array<{ name: string; percentage: number }>
  product_id?: string
  design_constraints?: Array<{
    id?: string
    name: string
    anchors: Array<{ layer_id: string; image_id: string }>
    blocked: Array<{ layer_id: string; image_id: string }>
    created_at?: number
  }>
}

export interface UpdateStudyStatusPayload {
  status: "active" | "paused" | "completed" | "draft"
}

// Full/partial update via PUT (backend expects PUT)
export type UpdateStudyPutPayload = Partial<{
  title: string
  background: string
  language: string
  last_step: number
  main_question: string
  orientation_text: string
  study_type: StudyType
  rating_scale: RatingScalePayload
  audience_segmentation: AudienceSegmentationPayload
  elements: ElementPayload[]
  study_layers: StudyLayerPayload[]
  classification_questions: ClassificationQuestionPayload[] // NEW: Include classification questions in updates
  status: "draft" | "active" | "paused" | "completed"
  toggle_shuffle?: boolean
  project_id?: string
  product_keys?: Array<{ name: string; percentage: number }>
  product_id?: string
  design_constraints?: Array<{
    id?: string
    name: string
    anchors: Array<{ layer_id: string; image_id: string }>
    blocked: Array<{ layer_id: string; image_id: string }>
    created_at?: number
  }>
  /** Layer BG URL, or null to clear. */
  background_image_url?: string | null
}>

// Fetch study details by ID
export async function getStudyDetails(studyId: string): Promise<StudyDetails> {
  const cleanId = normalizeStudyId(studyId)
  // console.log('=== HTTP REQUEST TO /studies/{id} ===')
  // console.log('URL:', `${API_BASE_URL}/studies/${cleanId}`)

  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  })

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Get study details failed (${res.status})`
    // console.log('Get study details error:', msg, data)
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  // console.log('Get study details success:', data)
  return data
}

// Get study preview for continue editing
export async function getStudyPreview(studyId: string): Promise<StudyDetails> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/preview`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  })

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Get study preview failed (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  return data
}

export async function listSavedDesigns(studyId: string, designType: SavedDesignType = "configurator"): Promise<SavedDesignPayload[]> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/saved-designs?design_type=${encodeURIComponent(designType)}`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  })
  if (res.status === 204) return []
  const text = await res.text().catch(() => "")
  let data: any = []
  try { data = text ? JSON.parse(text) : [] } catch { data = { detail: text } }
  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Failed to load saved designs (${res.status})`
    throw Object.assign(new Error(typeof msg === "string" ? msg : JSON.stringify(msg)), { status: res.status, data })
  }
  return data
}

/** Download the generated task matrix without loading the matrix JSON in the browser. */
export async function downloadTaskMatrixCsv(
  studyId: string
): Promise<{ blob: Blob; filename: string }> {
  const cleanId = normalizeStudyId(studyId)
  if (!cleanId) throw new Error("A study is required to download the matrix.")

  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 300_000)
  let res: Response
  try {
    res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/tasks/export.csv`, {
      method: "GET",
      headers: { Accept: "text/csv" },
      signal: controller.signal,
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("The matrix export took too long. Please try again.")
    }
    throw error
  } finally {
    window.clearTimeout(timeout)
  }

  if (res.status === 204) throw new Error("Your session expired. Sign in and try again.")
  if (!res.ok) {
    const text = await res.text().catch(() => "")
    let message = `Matrix download failed (${res.status})`
    try {
      const parsed = text ? JSON.parse(text) : null
      message = messageFromDetail(parsed?.detail) || message
    } catch {
      if (text.trim() && text.length < 400) message = text.trim()
    }
    throw Object.assign(new Error(message), { status: res.status })
  }

  const blob = await res.blob()
  if (!blob.size) throw new Error("The downloaded matrix was empty.")
  return {
    blob,
    filename: filenameFromDisposition(
      res.headers.get("Content-Disposition") || "",
      "study_matrix.csv",
    ),
  }
}

export async function createSavedDesign(
  studyId: string,
  name: string,
  configuration: SavedDesignConfigurationPayload,
  designType: SavedDesignType = "configurator"
): Promise<SavedDesignPayload> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/saved-designs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, design_type: designType, configuration }),
  })
  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }
  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Failed to save design (${res.status})`
    throw Object.assign(new Error(typeof msg === "string" ? msg : JSON.stringify(msg)), { status: res.status, data })
  }
  return data
}

export async function compareSavedDesigns(studyId: string, designIds: string[], designType: SavedDesignType = "configurator"): Promise<SavedDesignPayload[]> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/saved-designs/compare`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ design_ids: designIds, design_type: designType }),
  })
  const text = await res.text().catch(() => "")
  let data: any = []
  try { data = text ? JSON.parse(text) : [] } catch { data = { detail: text } }
  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Failed to compare saved designs (${res.status})`
    throw Object.assign(new Error(typeof msg === "string" ? msg : JSON.stringify(msg)), { status: res.status, data })
  }
  return data
}

async function readStudyJson<T>(res: Response, fallback: string): Promise<T> {
  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }
  if (!res.ok) {
    const detail = data && (data.detail || data.message)
    const msg = typeof detail === "string"
      ? detail
      : Array.isArray(detail)
        ? detail.map((item) => item?.msg || item).filter(Boolean).join(" ")
        : text || fallback
    throw Object.assign(new Error(msg || fallback), { status: res.status, data })
  }
  return data as T
}

export async function getSavedDesign(studyId: string, designId: string): Promise<SavedDesignPayload> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/saved-designs/${designId}`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  })
  return readStudyJson<SavedDesignPayload>(res, `Failed to load saved design (${res.status})`)
}

export async function listDesignCategories(studyId: string): Promise<DesignCategoryPayload[]> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/design-categories`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  })
  if (res.status === 204) return []
  return readStudyJson<DesignCategoryPayload[]>(res, `Failed to load categories (${res.status})`)
}

const PPTX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation"

function filenameFromDisposition(disposition: string, fallback: string): string {
  const utf8 = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(disposition)
  if (utf8?.[1]) {
    try {
      return decodeURIComponent(utf8[1].trim())
    } catch {
      /* fall through */
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(disposition)
  return plain?.[1]?.trim() || fallback
}

function messageFromDetail(detail: unknown): string {
  if (typeof detail === "string" && detail.trim()) return detail.trim()
  if (Array.isArray(detail)) {
    const parts = detail
      .map((item) => {
        if (typeof item === "string") return item.trim()
        if (item && typeof item === "object" && "msg" in item) return String((item as { msg?: unknown }).msg || "").trim()
        return ""
      })
      .filter(Boolean)
    if (parts.length) return parts.join(" ")
  }
  return ""
}

/** Download the combination readout for one report-builder category. */
export async function downloadDesignCategoryPpt(
  studyId: string,
  categoryId: string,
  analysis?: unknown,
): Promise<{ blob: Blob; filename: string }> {
  const cleanId = normalizeStudyId(studyId)
  const cleanCategory = String(categoryId || "").trim()
  if (!cleanId || !cleanCategory) throw new Error("A saved category is required")

  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 180_000)
  let res: Response
  try {
    res = await fetchWithAuth(
      `${API_BASE_URL}/studies/${cleanId}/design-categories/${encodeURIComponent(cleanCategory)}/export-ppt`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: PPTX_MEDIA_TYPE },
        body: JSON.stringify({ analysis: analysis ?? null }),
        signal: controller.signal,
      },
    )
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("The report is taking longer than expected. Please try again.")
    }
    if (error instanceof TypeError) {
      throw new Error("The download could not reach the server. Check your connection and try again.")
    }
    throw error
  } finally {
    window.clearTimeout(timer)
  }

  if (res.status === 204) {
    throw new Error("Your session expired. Sign in and try the download again.")
  }
  if (!res.ok) {
    let message = res.status === 404
      ? "This category could not be found. Refresh the report builder and try again."
      : `Failed to download this report (${res.status})`
    const text = await res.text().catch(() => "")
    if (text) {
      try {
        const parsed = messageFromDetail(JSON.parse(text)?.detail)
        if (parsed) message = parsed
      } catch {
        const trimmed = text.trim()
        if (trimmed && trimmed.length < 400 && !trimmed.startsWith("<")) message = trimmed
      }
    }
    throw Object.assign(new Error(message), { status: res.status })
  }
  const blob = await res.blob()
  if (!blob || blob.size === 0) throw new Error("The generated report was empty. Please try again.")
  const contentType = (blob.type || res.headers.get("Content-Type") || "").toLowerCase()
  if (contentType.includes("json") || contentType.startsWith("text/")) {
    throw new Error("The server did not return a PowerPoint file. Please try again.")
  }
  return {
    blob,
    filename: filenameFromDisposition(res.headers.get("Content-Disposition") || "", "Combination Readout.pptx"),
  }
}

export async function assignDesignCategory(studyId: string, payload: DesignCategoryAssignPayload): Promise<DesignCategoryAssignResult> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/design-categories/assignments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
  return readStudyJson<DesignCategoryAssignResult>(res, `Failed to add to category (${res.status})`)
}

export async function renameDesignCategory(studyId: string, categoryId: string, name: string): Promise<DesignCategoryPayload> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/design-categories/${categoryId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  })
  return readStudyJson<DesignCategoryPayload>(res, `Failed to rename category (${res.status})`)
}

export async function deleteDesignCategory(studyId: string, categoryId: string): Promise<void> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/design-categories/${categoryId}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
  })
  if (res.ok || res.status === 204) return
  await readStudyJson(res, `Failed to delete category (${res.status})`)
}

export async function reorderDesignCategoryItems(
  studyId: string,
  categoryId: string,
  savedDesignIds: string[],
): Promise<DesignCategoryPayload> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(
    `${API_BASE_URL}/studies/${cleanId}/design-categories/${categoryId}/items/order`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ saved_design_ids: savedDesignIds }),
    },
  )
  return readStudyJson<DesignCategoryPayload>(res, `Failed to reorder combinations (${res.status})`)
}

export async function removeDesignCategoryItem(studyId: string, categoryId: string, savedDesignId: string): Promise<void> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(
    `${API_BASE_URL}/studies/${cleanId}/design-categories/${categoryId}/items/${savedDesignId}`,
    { method: "DELETE", headers: { "Content-Type": "application/json" } }
  )
  if (res.ok || res.status === 204) return
  await readStudyJson(res, `Failed to remove combination (${res.status})`)
}

export async function renameSavedDesign(studyId: string, designId: string, name: string): Promise<SavedDesignPayload> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/saved-designs/${designId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  })
  return readStudyJson<SavedDesignPayload>(res, `Failed to rename saved design (${res.status})`)
}

export async function deleteSavedDesign(studyId: string, designId: string): Promise<void> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/saved-designs/${designId}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
  })
  if (res.ok || res.status === 204) return
  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }
  const msg = (data && (data.detail || data.message)) || text || `Failed to delete saved design (${res.status})`
  throw Object.assign(new Error(typeof msg === "string" ? msg : JSON.stringify(msg)), { status: res.status, data })
}

// Update study status (pause/activate/complete)
export async function updateStudyStatus(studyId: string, status: "active" | "paused" | "completed" | "draft"): Promise<StudyDetails> {
  const cleanId = normalizeStudyId(studyId)
  console.log('=== HTTP REQUEST TO /studies/{id} (PATCH) ===')
  console.log('URL:', `${API_BASE_URL}/studies/${cleanId}`)
  console.log('Status update:', status)

  const payload: UpdateStudyStatusPayload = { status }

  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Update study status failed (${res.status})`
    // console.log('Update study status error:', msg, data)
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  // console.log('Update study status success:', data)
  return data
}

// PUT update study (e.g., activate via status change)
export async function putUpdateStudy(studyId: string, payload: UpdateStudyPutPayload, last_step: number): Promise<StudyDetails> {
  const cleanId = normalizeStudyId(studyId)
  // Prepare a safe payload: some backend validations reject fields depending on study type
  // e.g., `study_layers` should only be sent for `layer` studies. Read local step2 to decide.
  let safePayload: any = payload || {}

  // A status change sends no study type. Guessing "grid" from the create-study wizard
  // must not clear a layer study's background. Only an explicit non-layer type does that.
  const typeWasExplicit = safePayload.study_type != null && String(safePayload.study_type).trim() !== ""

  // IMPORTANT: If study_type is explicitly in the payload, we use it to determine validation rules
  // Otherwise fall back to localStorage
  let effectiveType = safePayload.study_type
  if (!effectiveType) {
    try {
      const s2 = get("cs_step2", { type: "grid" }) as any
      effectiveType = (s2?.type || "grid").toString()
      console.log('[API] No study_type in payload, using localStorage:', effectiveType)
    } catch (e) {
      effectiveType = "grid"
      console.warn('[API] Could not determine study type from localStorage, defaulting to grid', e)
    }
  }

  const normalizedType = String(effectiveType).toLowerCase()

  // Defensive: Strip layer-specific fields for non-layer studies (grid, text)
  // This prevents backend 400 errors if state is dirty (e.g. switching types).
  if (normalizedType !== 'layer') {
    if (safePayload.hasOwnProperty('study_layers')) {
      delete safePayload.study_layers
      console.log(`[API] Removed study_layers from PUT payload for ${normalizedType} study`)
    }
    if (typeWasExplicit && !Object.prototype.hasOwnProperty.call(safePayload, 'background_image_url')) {
      safePayload.background_image_url = null
    }
  }


  // Add last_step if provided
  if (last_step !== undefined) {
    safePayload.last_step = last_step
  }

  // Inject project_id from URL if missing
  if (!safePayload.project_id && typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search)
    const projId = params.get('proj_id')
    if (projId) safePayload.project_id = projId
  }

  console.log('[API] PUT study update - Study ID:', cleanId)
  console.log('[API] PUT study update - Final payload:', JSON.stringify(safePayload, null, 2))

  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(safePayload),
  })

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `PUT study update failed (${res.status})`

    // Handle case where study is already launched (prevents further editing)
    if (typeof msg === 'string' && msg.toLowerCase().includes('already been launched')) {
      if (typeof window !== 'undefined') {
        alert(msg)
        window.location.href = '/home'
        return {} as any // Return empty to stop execution while redirect happens
      }
    }

    console.log('[API] PUT study update error:', msg, data)
    console.log('[API] PUT study update error - Payload was:', JSON.stringify(safePayload, null, 2))
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  // console.log('PUT study update success:', data)
  return data
}

// Fire-and-forget wrapper for PUT updates
export function putUpdateStudyAsync(studyId: string, payload: UpdateStudyPutPayload, last_step?: number) {
  if (typeof window === 'undefined') return
  if (last_step !== undefined) {
    try {
      const current = Number(localStorage.getItem('cs_study_last_step') || 0)
      if (last_step > current) localStorage.setItem('cs_study_last_step', String(last_step))
    } catch { /* ignore */ }
  }
  putUpdateStudy(studyId, payload, last_step ?? 8).catch((err) => {
    console.error('Background PUT update failed:', err)
  })
}

function getStudyIdFromLocalStorage(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = localStorage.getItem('cs_study_id')
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw)
      return typeof parsed === 'string' ? parsed : String(parsed)
    } catch {
      return raw
    }
  } catch {
    return null
  }
}

function getStudyTypeFromLocalStorage(): string {
  try {
    const s2 = localStorage.getItem('cs_step2')
    if (s2) return JSON.parse(s2).type || 'grid'
  } catch { /* ignore */ }
  return 'grid'
}

/** Create a minimal study shell (used by Step 1 Save & Next / stepper leave). */
export async function createStudyMinimal(
  title: string,
  background: string,
  language: string,
  projectId?: string | null
): Promise<{ id?: string; study_id?: string } & Record<string, unknown>> {
  let resolvedProjectId = projectId
  if (!resolvedProjectId && typeof window !== 'undefined') {
    resolvedProjectId = new URLSearchParams(window.location.search).get('proj_id')
  }

  const res = await fetchWithAuth(`${API_BASE_URL}/studies/minimal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title,
      background,
      language: language.toLowerCase().substring(0, 2),
      ...(resolvedProjectId && { project_id: resolvedProjectId }),
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error((data && (data.detail || data.message)) || 'Failed to create study')
  }
  return data
}

/**
 * Ensure a study exists for create-study Step 1 data in localStorage.
 * Creates via /studies/minimal when cs_study_id is missing, then PUTs step 1 fields.
 * Used by Save & Next and by stepper navigation away from Step 1.
 */
export async function ensureStudyExistsFromStep1(): Promise<string> {
  if (typeof window === 'undefined') throw new Error('Not in browser')

  const s1 = get('cs_step1', { title: '', description: '', language: 'en', agree: false }) as {
    title?: string
    description?: string
    language?: string
    agree?: boolean
  }
  const title = (s1.title || '').trim()
  const description = (s1.description || '').trim()
  const language = (s1.language || 'en').toString()
  if (!title || !description || !s1.agree) {
    throw new Error('Complete Step 1 (title, description, and terms) before continuing.')
  }

  const langCode = language.toLowerCase().substring(0, 2)
  const step1Payload = {
    title,
    background: description,
    language: langCode,
    last_step: 1,
  }

  let studyId = getStudyIdFromLocalStorage()
  if (!studyId) {
    const response = await createStudyMinimal(title, description, language)
    const createdId = response.id || response.study_id
    if (!createdId) throw new Error('No study ID returned')
    studyId = String(createdId)
    localStorage.setItem('cs_study_id', studyId)
  }

  putUpdateStudyAsync(studyId, step1Payload, 1)
  return studyId
}

/** Persist the current create-study step to the backend when navigating via stepper or Back (not Save & Next). */
export function saveStudyStepOnNavigate(stepNumber: number, isSpecialCreator = false): void {
  if (typeof window === 'undefined') return
  const studyId = getStudyIdFromLocalStorage()
  if (!studyId) return

  switch (stepNumber) {
    case 1: {
      const s1 = get('cs_step1', { title: '', description: '', language: 'en', agree: false }) as {
        title?: string
        description?: string
        language?: string
      }
      const langCode = (s1.language || 'en').toString().toLowerCase().substring(0, 2)
      putUpdateStudyAsync(studyId, {
        title: s1.title,
        background: s1.description,
        language: langCode,
        last_step: 1,
      }, 1)
      break
    }
    case 2: {
      const s2 = get('cs_step2', { type: 'grid', mainQuestion: '', orientationText: '' }) as {
        type?: string
        mainQuestion?: string
        orientationText?: string
      }
      updateStudyAsync(studyId, {
        last_step: 2,
        type: (s2.type as StudyType) || 'grid',
        main_question: s2.mainQuestion || '',
        orientation_text: s2.orientationText || '',
      })
      break
    }
    case 3: {
      const s3 = get('cs_step3', { minValue: 1, maxValue: 5, minLabel: '', maxLabel: '', middleLabel: '' }) as {
        minValue?: number
        maxValue?: number
        minLabel?: string
        maxLabel?: string
        middleLabel?: string
      }
      putUpdateStudyAsync(studyId, {
        rating_scale: {
          min_value: s3.minValue ?? 1,
          max_value: s3.maxValue ?? 5,
          min_label: s3.minLabel || '',
          max_label: s3.maxLabel || '',
          middle_label: isSpecialCreator ? '' : (s3.middleLabel || ''),
        },
      }, 3)
      break
    }
    case 4: {
      const classification_questions = buildClassificationQuestionsPayloadFromLocalStorage()
      const payload: UpdateStudyPutPayload = {
        last_step: 4,
        study_type: getStudyTypeFromLocalStorage() as StudyType,
        classification_questions: classification_questions.length > 0 ? classification_questions : undefined,
        toggle_shuffle: localStorage.getItem('cs_step4_shuffle') === 'true',
      }
      putUpdateStudyAsync(studyId, payload, 4)
      break
    }
    case 5: {
      const payload = buildStudyPayloadFromLocalStorage()
      if (payload.audience_segmentation) {
        delete payload.audience_segmentation.number_of_respondents
      }
      putUpdateStudyAsync(studyId, payload, 5)
      break
    }
    case 6: {
      const classification_questions = buildClassificationQuestionsPayloadFromLocalStorage()
      putUpdateStudyAsync(studyId, {
        last_step: 6,
        study_type: getStudyTypeFromLocalStorage() as StudyType,
        classification_questions: classification_questions.length > 0 ? classification_questions : undefined,
      }, 6)
      break
    }
    case 7: {
      const s6 = get('cs_step6', { respondents: 0, countries: [], genderMale: 0, genderFemale: 0, ageSelections: {} }) as {
        respondents?: number
        countries?: string[]
        genderMale?: number
        genderFemale?: number
        ageSelections?: Record<string, { checked?: boolean; percent?: string | number }>
      }
      const age_distribution = buildAgeDistributionPayload(s6.ageSelections || {})
      putUpdateStudyAsync(studyId, {
        last_step: 7,
        audience_segmentation: {
          number_of_respondents: Math.min(1500, Math.max(1, Number(s6.respondents || 0))),
          country: Array.isArray(s6.countries) ? s6.countries.join(', ') : String(s6.countries || ''),
          gender_distribution: { male: Number(s6.genderMale || 0), female: Number(s6.genderFemale || 0) },
          age_distribution,
        },
      }, 7)
      break
    }
    case 8: {
      if (isSpecialCreator) {
        try {
          const keysRaw = localStorage.getItem('cs_step_keys')
          if (!keysRaw) break
          const parsed = JSON.parse(keysRaw)
          const keys = Array.isArray(parsed) ? parsed : (parsed?.keys ?? [])
          const productId = Array.isArray(parsed) ? '' : (parsed?.productId ?? parsed?.product_id ?? '')
          const validKeys = keys.filter((k: { name?: string }) => k && typeof k.name === 'string' && k.name.trim().length > 0)
          if (validKeys.length > 0) {
            putUpdateStudyAsync(studyId, {
              product_keys: validKeys,
              product_id: String(productId).trim().slice(0, 100) || undefined,
            }, 8)
          }
        } catch { /* ignore */ }
      } else {
        putUpdateStudyAsync(studyId, { last_step: 8 }, 8)
      }
      break
    }
    case 9: {
      putUpdateStudyAsync(studyId, { last_step: 9 }, 9)
      break
    }
    case 10: {
      putUpdateStudyAsync(studyId, { last_step: 10 }, 10)
      break
    }
    default:
      break
  }
}

export async function upsertStudyDesignConstraint(
  studyId: string,
  constraint: ApiDesignConstraint & { id: string }
): Promise<{ design_constraints: ApiDesignConstraint[] }> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/design-constraints/${encodeURIComponent(constraint.id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(constraint),
  })

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Failed to save design constraint (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  return data
}

export async function deleteStudyDesignConstraint(
  studyId: string,
  constraintId: string
): Promise<{ design_constraints: ApiDesignConstraint[] }> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/design-constraints/${encodeURIComponent(constraintId)}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
  })

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Failed to delete design constraint (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  return data
}

// Member Management API
export interface StudyMember {
  id: string
  email: string
  role: 'admin' | 'editor' | 'viewer'
  user_id?: string
  invited_email?: string
  name?: string
  status?: string
}

export async function getStudyMembers(studyId: string): Promise<StudyMember[]> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/members`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  })

  if (!res.ok) {
    throw new Error(`Failed to fetch study members: ${res.status}`)
  }

  return await res.json()
}

export async function inviteStudyMember(studyId: string, email: string, role: string): Promise<any> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/members/invite`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, role }),
  })

  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.detail || "Failed to invite member")
  }

  return data
}

export async function updateStudyMemberRole(studyId: string, memberId: string, role: string): Promise<any> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/members/${memberId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role }),
  })

  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data?.detail || "Failed to update member role")
  }

  if (res.status === 204) return {}
  return await res.json().catch(() => ({}))
}

export async function removeStudyMember(studyId: string, memberId: string): Promise<any> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/members/${memberId}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
  })

  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data?.detail || "Failed to remove member")
  }

  if (res.status === 204) return {}
  return await res.json().catch(() => ({}))
}

export async function getStudyDetailsWithoutAuth(studyId: string): Promise<StudyDetails> {
  const cleanId = normalizeStudyId(studyId)
  // console.log('=== HTTP REQUEST TO /studies/blic/{id} ===')
  // console.log('URL:', `${API_BASE_URL}/studies/public/${cleanId}`)

  const res = await fetch(`${API_BASE_URL}/studies/public/${cleanId}`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  })

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Get study details failed (${res.status})`
    // console.log('Get study details error:', msg, data)
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  // console.log('Get study details success:', data)
  return data
}

// Get study details for start study flow (uses new endpoint)
export async function getStudyDetailsForStart(studyId: string): Promise<StudyDetails> {
  const cleanId = normalizeStudyId(studyId)
  // console.log('=== HTTP REQUEST TO /studies/public/{id}/details ===')
  // console.log('URL:', `${API_BASE_URL}/studies/public/${cleanId}/details`)

  const res = await fetch(`${API_BASE_URL}/studies/public/${cleanId}/details`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  })

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Get study details failed (${res.status})`
    // console.log('Get study details error:', msg, data)
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  // console.log('Get study details success:', data)
  return data
}

// Fetch private study details by ID (requires authentication and ownership)
export async function getPrivateStudyDetails(studyId: string): Promise<StudyDetails> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/private/${cleanId}`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  })

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Get private study details failed (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  return data
}

// Fetch study details for shareable preview (API-driven)
export async function getStudyDetailsForSharedPreview(studyId: string): Promise<any> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetch(`${API_BASE_URL}/responses/respondent/preview/study/${cleanId}/info`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  })

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Get shared preview details failed (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  return data
}

/**
 * Fetch basic study details for public preview.
 * Returns: { id, title, study_type, orientation_text, language, creator_email, etc. }
 */
export async function getPublicPreviewDetails(studyId: string): Promise<any> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetch(`${API_BASE_URL}/studies/public/preview/${cleanId}`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  })

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Get public preview details failed (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  return data
}

// NEW: Public share details for id/share page
export async function getPublicShareDetails(studyId: string): Promise<{ id: string; title: string; study_type: string; status: string; share_url: string }> {
  const url = `${API_BASE_URL}/studies/share/details?study_id=${encodeURIComponent(studyId)}`
  const res = await fetch(url, { method: 'GET', headers: { 'Content-Type': 'application/json' } })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Failed to fetch share details: ${res.status} ${text}`)
  }
  return res.json()
}

// Check if the logged-in user is the owner of a study and if study is active
export async function checkStudyOwnership(studyId: string): Promise<{ is_owner: boolean; is_active: boolean }> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/is-owner`, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  })

  const text = await res.text().catch(() => "")
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Check study ownership failed (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  return {
    is_owner: data.is_owner === true,
    is_active: data.is_active === true
  }
}

// Home page studies API
export type StudyStatusFilter = 'active' | 'draft' | 'completed' | 'paused'
export type StudyTimeRange = 'all' | '7d' | '30d' | '90d' | '365d'

export interface StudyListItem {
  id: string
  title: string
  study_type: StudyType
  status: StudyStatusFilter
  created_at: string
  total_responses: number
  completed_responses: number
  abandoned_responses: number
  last_step?: number
  project_id?: string
  respondents_target?: number
  respondents_completed?: number
  product_id?: string | null
  /** User's role for this study (from get studies API). Used to show/hide copy and delete. */
  user_role?: 'admin' | 'editor' | 'viewer'
}

export interface StudyStatusCounts {
  total: number
  active: number
  draft: number
  completed: number
  paused: number
}

export interface StudiesResponse {
  items: StudyListItem[]
  total: number
  page: number
  per_page: number
  total_pages: number
  has_next: boolean
  has_previous: boolean
  status_counts: StudyStatusCounts
  /** @deprecated legacy shape */
  studies?: StudyListItem[]
}

export interface GetStudiesParams {
  page?: number
  per_page?: number
  search?: string
  status?: StudyStatusFilter | 'all'
  study_type?: StudyType | 'all'
  time_range?: StudyTimeRange
}

const EMPTY_STATUS_COUNTS: StudyStatusCounts = {
  total: 0,
  active: 0,
  draft: 0,
  completed: 0,
  paused: 0,
}

function normalizeStudiesResponse(data: unknown, page = 1, per_page = 10): StudiesResponse {
  if (Array.isArray(data)) {
    const items = data as StudyListItem[]
    return {
      items,
      total: items.length,
      page,
      per_page,
      total_pages: items.length > 0 ? 1 : 0,
      has_next: false,
      has_previous: false,
      status_counts: EMPTY_STATUS_COUNTS,
    }
  }

  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>
    const items = Array.isArray(obj.items)
      ? (obj.items as StudyListItem[])
      : Array.isArray(obj.studies)
        ? (obj.studies as StudyListItem[])
        : []
    const total = Number(obj.total ?? items.length) || 0
    const resolvedPage = Number(obj.page ?? page) || 1
    const resolvedPerPage = Number(obj.per_page ?? per_page) || 10
    const totalPages = Number(obj.total_pages ?? (resolvedPerPage > 0 ? Math.ceil(total / resolvedPerPage) : 0)) || 0
    const counts = (obj.status_counts && typeof obj.status_counts === 'object')
      ? {
          total: Number((obj.status_counts as StudyStatusCounts).total || 0),
          active: Number((obj.status_counts as StudyStatusCounts).active || 0),
          draft: Number((obj.status_counts as StudyStatusCounts).draft || 0),
          completed: Number((obj.status_counts as StudyStatusCounts).completed || 0),
          paused: Number((obj.status_counts as StudyStatusCounts).paused || 0),
        }
      : EMPTY_STATUS_COUNTS

    return {
      items,
      total,
      page: resolvedPage,
      per_page: resolvedPerPage,
      total_pages: totalPages,
      has_next: Boolean(obj.has_next ?? resolvedPage < totalPages),
      has_previous: Boolean(obj.has_previous ?? resolvedPage > 1),
      status_counts: counts,
    }
  }

  return {
    items: [],
    total: 0,
    page,
    per_page,
    total_pages: 0,
    has_next: false,
    has_previous: false,
    status_counts: EMPTY_STATUS_COUNTS,
  }
}

function buildStudiesQuery(params: GetStudiesParams = {}): string {
  const qs = new URLSearchParams()
  const page = params.page ?? 1
  const perPage = params.per_page ?? 10
  qs.set('page', String(page))
  qs.set('per_page', String(perPage))
  if (params.search?.trim()) qs.set('search', params.search.trim())
  if (params.status && params.status !== 'all') qs.set('status', params.status)
  if (params.study_type && params.study_type !== 'all') qs.set('study_type', params.study_type)
  if (params.time_range && params.time_range !== 'all') qs.set('time_range', params.time_range)
  return qs.toString()
}

export async function getStudies(params: GetStudiesParams | number = 1, per_page: number = 10): Promise<StudiesResponse> {
  const normalized: GetStudiesParams =
    typeof params === 'number'
      ? { page: params, per_page }
      : { page: 1, per_page: 10, ...params }

  const query = buildStudiesQuery(normalized)
  const response = await fetchWithAuth(`${API_BASE_URL}/studies?${query}`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
    },
  })

  // 204 = auth redirect in progress (fetchWithAuth returned no-content); don't parse body
  if (response.status === 204) {
    return normalizeStudiesResponse([], normalized.page, normalized.per_page)
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    let errorData: unknown = {}
    try { errorData = text ? JSON.parse(text) : {} } catch { /* empty or invalid JSON */ }
    throw new Error(`Failed to get studies: ${response.status} ${JSON.stringify(errorData)}`)
  }

  const text = await response.text().catch(() => '')
  if (!text.trim()) {
    return normalizeStudiesResponse([], normalized.page, normalized.per_page)
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return normalizeStudiesResponse([], normalized.page, normalized.per_page)
  }

  return normalizeStudiesResponse(data, normalized.page, normalized.per_page)
}

export async function getStudyBasicDetails(studyId: string): Promise<any> {
  const cleanId = normalizeStudyId(studyId)
  try {
    const response = await fetch(`${API_BASE_URL}/studies/${cleanId}/basic`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    })

    if (!response.ok) {
      throw new Error(`Failed to fetch study basic details: ${response.status}`)
    }

    return await response.json()
  } catch (error) {
    console.error('Error fetching study basic details:', error)
    throw error
  }
}

/** Study basic-2 response (includes classification_questions, study_config, total_responses) */
export interface StudyBasicDetails2 {
  id: string
  title: string
  status: string
  study_type: string
  created_at: string
  background?: string
  main_question?: string
  orientation_text?: string
  rating_scale?: { min_value: number; max_value: number; min_label: string; max_label: string; middle_label?: string }
  study_config?: {
    country?: string
    aspect_ratio?: string
    number_of_respondents?: number
    age_distribution?: Record<string, number>
    gender_distribution?: Record<string, number>
  }
  classification_questions?: Array<{
    question_id?: string
    question_text?: string
    question_type?: string
    is_required?: boolean
    order?: number
    answer_options?: Array<{ id: string; text: string; order?: number }>
    config?: Record<string, unknown>
    id?: string
  }>
  element_count?: number
  toggle_shuffle?: boolean
  product_keys?: Array<{ name: string; percentage: number }>
  product_id?: string
  total_responses?: number
}

/**
 * Fetch study details for synthetic respondent page (basic-2).
 * Returns classification_questions, study_config, total_responses.
 * Run in background — no blocking UI.
 */
export async function getStudyBasicDetails2(studyId: string): Promise<StudyBasicDetails2> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/basic-2`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json' },
  })
  const text = await res.text().catch(() => '')
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }
  if (!res.ok) {
    const msg = (data?.detail ?? data?.message ?? text) || `Failed to fetch study details (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }
  return data as StudyBasicDetails2
}

export interface SimulateAIRespondentsPayload {
  max_respondents: number
  is_special_creator: boolean
  /** If true, use fallback (random) ratings instead of ChatGPT API. */
  randomize?: boolean
}

/**
 * Simulate AI respondents for a study.
 * POST /studies/{study_id}/simulate-ai-respondents
 */
export async function simulateAIRespondents(
  studyId: string,
  payload: SimulateAIRespondentsPayload
): Promise<any> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/simulate-ai-respondents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const text = await res.text().catch(() => '')
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }
  if (!res.ok) {
    const msg = (data?.detail ?? data?.message ?? text) || `Simulate AI respondents failed (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }
  return data
}

export interface SimulateAIRespondentsResponse {
  job_id: string
  message?: string
  study_id?: string
  respondents_requested?: number
  stream_url?: string
}

export interface SimulateAIStatusResponse {
  job_id: string
  study_id?: string
  status: "pending" | "started" | "processing" | "completed" | "failed" | "cancelled"
  progress: number
  message?: string
  respondents_requested?: number
  created_at?: string
  started_at?: string
  completed_at?: string | null
  error?: string | null
  result?: unknown
}

/**
 * Get simulate AI respondents job status.
 * GET /studies/simulate-ai-respondents/status/{job_id}
 */
export async function getSimulateAIStatus(jobId: string): Promise<SimulateAIStatusResponse> {
  const url = `${API_BASE_URL}/studies/simulate-ai-respondents/status/${encodeURIComponent(jobId)}`
  const res = await fetchWithAuth(url, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
  })
  const text = await res.text().catch(() => "")
  let data: any = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { detail: text }
  }
  if (!res.ok) {
    const msg = (data?.detail ?? data?.message ?? text) || `Get simulate status failed (${res.status})`
    throw Object.assign(new Error(typeof msg === "string" ? msg : JSON.stringify(msg)), { status: res.status, data })
  }
  return data as SimulateAIStatusResponse
}

/**
 * Subscribe to simulate AI respondents stream via SSE.
 * GET /studies/simulate-ai-respondents/stream/{job_id}
 * Uses fetch with Authorization header (EventSource doesn't support custom headers).
 * Events may contain: { completed: number } or { respondents_completed: number }
 */
export function subscribeSimulateAIStream(
  jobId: string,
  onData: (completed: number) => void,
  onError?: (err: unknown) => void
): () => void {
  let stopped = false
  const abortController = new AbortController()

  const run = async () => {
    try {
      const url = `${API_BASE_URL}/studies/simulate-ai-respondents/stream/${encodeURIComponent(jobId)}`
      const res = await fetchWithAuth(url, {
        method: "GET",
        headers: { Accept: "text/event-stream" },
        signal: abortController.signal,
      })

      if (!res.ok || !res.body) {
        if (!stopped) onError?.(new Error(`Stream failed: ${res.status}`))
        return
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""

      while (!stopped) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split("\n")
        buffer = lines.pop() ?? ""
        for (const line of lines) {
            if (line.startsWith("data: ")) {
              const json = line.slice(6).trim()
              if (!json || json === "[DONE]") continue
              try {
                const data = JSON.parse(json) as Record<string, unknown>
                const requested = typeof data.respondents_requested === "number" ? data.respondents_requested : 0
                const progressPct = typeof data.progress === "number" ? data.progress : 0
                const completed = requested > 0
                  ? Math.round((progressPct / 100) * requested)
                  : (typeof data.completed === "number" ? data.completed : null) ??
                    (typeof data.respondents_completed === "number" ? data.respondents_completed : null) ??
                    (typeof data.count === "number" ? data.count : 0) ??
                    0
                if (typeof completed === "number" && completed >= 0 && !stopped) onData(completed)
              } catch {
                // ignore parse errors
              }
            }
        }
      }
    } catch (e) {
      if (!stopped && (e as Error)?.name !== "AbortError") onError?.(e)
    }
  }

  run()

  return () => {
    stopped = true
    abortController.abort()
  }
}

/**
 * Progress update from WebSocket simulation subscription
 */
export interface SimulateAIProgressUpdate {
  type: 'progress' | 'completed' | 'failed' | 'ping'
  progress?: number
  message?: string
  error?: string
  respondents_completed?: number
  respondents_requested?: number
}

/**
 * Subscribe to AI simulation progress via WebSocket with automatic reconnection.
 * Falls back to SSE/polling if WebSocket fails.
 * Includes visibility API integration to reconnect when tab becomes visible.
 * 
 * @param jobId - The simulation job ID
 * @param respondentsRequested - Total number of respondents requested (for progress calculation)
 * @param onProgress - Callback for progress updates
 * @param onComplete - Callback when simulation completes
 * @param onError - Callback when simulation fails
 * @param signal - Optional AbortSignal to cancel the subscription
 * @returns Unsubscribe function
 */
export function subscribeSimulateAIWebSocket(
  jobId: string,
  respondentsRequested: number,
  onProgress: (completed: number, progress: number, message?: string) => void,
  onComplete: (totalCompleted: number) => void,
  onError: (error: string) => void,
  signal?: AbortSignal
): () => void {
  let stopped = false
  let ws: WebSocket | null = null
  let fallbackToSSE = false
  let reconnectAttempts = 0
  let reconnectTimeout: ReturnType<typeof setTimeout> | null = null
  let lastMessageTime = Date.now()
  let healthCheckInterval: ReturnType<typeof setInterval> | null = null
  let jobCompleted = false
  const maxReconnectAttempts = 5
  const maxReconnectDelay = 30000

  const cleanup = () => {
    stopped = true
    if (ws) {
      try { ws.close() } catch { /* ignore */ }
      ws = null
    }
    if (reconnectTimeout) {
      clearTimeout(reconnectTimeout)
      reconnectTimeout = null
    }
    if (healthCheckInterval) {
      clearInterval(healthCheckInterval)
      healthCheckInterval = null
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }

  const handleVisibilityChange = () => {
    if (stopped || jobCompleted) return
    
    if (document.visibilityState === 'visible') {
      console.log('[WS-Simulate] Tab became visible, checking connection...')
      
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        console.log('[WS-Simulate] Connection lost while hidden, reconnecting...')
        reconnectAttempts = 0
        reconnectWebSocket()
      } else {
        const timeSinceLastMessage = Date.now() - lastMessageTime
        if (timeSinceLastMessage > 60000) {
          console.log('[WS-Simulate] Connection stale, reconnecting...')
          if (ws) {
            try { ws.close() } catch { /* ignore */ }
          }
          reconnectWebSocket()
        }
      }
    }
  }

  if (signal) {
    signal.addEventListener('abort', cleanup, { once: true })
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }

  const startSSEFallback = () => {
    if (stopped || fallbackToSSE || jobCompleted) return
    fallbackToSSE = true
    console.log('[WS-Simulate] Falling back to SSE for job:', jobId)
    
    const sseCleanup = subscribeSimulateAIStream(
      jobId,
      (completed) => {
        if (stopped || jobCompleted) return
        const progress = respondentsRequested > 0 ? (completed / respondentsRequested) * 100 : 0
        onProgress(completed, progress)
        
        if (completed >= respondentsRequested && respondentsRequested > 0) {
          jobCompleted = true
          onComplete(completed)
          cleanup()
        }
      },
      (err) => {
        if (stopped || jobCompleted) return
        onError((err as Error)?.message || 'SSE stream failed')
      }
    )
    
    if (signal) {
      signal.addEventListener('abort', sseCleanup, { once: true })
    }
  }

  const reconnectWebSocket = () => {
    if (stopped || fallbackToSSE || jobCompleted) return
    
    if (reconnectAttempts >= maxReconnectAttempts) {
      console.log('[WS-Simulate] Max reconnects reached, falling back to SSE')
      startSSEFallback()
      return
    }

    const delay = Math.min(1000 * Math.pow(2, reconnectAttempts), maxReconnectDelay)
    reconnectAttempts++
    
    console.log(`[WS-Simulate] Reconnecting in ${delay}ms (attempt ${reconnectAttempts}/${maxReconnectAttempts})`)
    
    reconnectTimeout = setTimeout(() => {
      if (!stopped && !fallbackToSSE && !jobCompleted) {
        startWebSocket()
      }
    }, delay)
  }

  const startWebSocket = () => {
    if (stopped || jobCompleted) return

    const wsBaseUrl = getWebSocketUrl()
    const token = getAccessTokenForWS()

    if (!wsBaseUrl || !token) {
      console.log('[WS-Simulate] No WebSocket URL or token, falling back to SSE')
      startSSEFallback()
      return
    }

    try {
      const wsUrl = `${wsBaseUrl}/ws/simulate-ai/${encodeURIComponent(jobId)}?token=${encodeURIComponent(token)}`
      console.log('[WS-Simulate] Connecting to:', wsUrl.replace(token, '***'))
      ws = new WebSocket(wsUrl)

      ws.onopen = () => {
        console.log('[WS-Simulate] Connected for job:', jobId)
        reconnectAttempts = 0
        lastMessageTime = Date.now()
        
        if (healthCheckInterval) clearInterval(healthCheckInterval)
        healthCheckInterval = setInterval(() => {
          if (stopped || jobCompleted) {
            if (healthCheckInterval) clearInterval(healthCheckInterval)
            return
          }
          
          const timeSinceLastMessage = Date.now() - lastMessageTime
          if (timeSinceLastMessage > 45000 && ws && ws.readyState === WebSocket.OPEN) {
            console.log('[WS-Simulate] Connection appears stale, closing for reconnect...')
            try { ws.close() } catch { /* ignore */ }
          }
        }, 15000)
      }

      ws.onmessage = (ev) => {
        lastMessageTime = Date.now()
        
        try {
          const message = JSON.parse(ev.data) as SimulateAIProgressUpdate
          
          if (message.type === 'progress') {
            const completed = message.respondents_completed ?? 
              (respondentsRequested > 0 && typeof message.progress === 'number' 
                ? Math.round((message.progress / 100) * respondentsRequested) 
                : 0)
            const progress = message.progress ?? 0
            onProgress(completed, progress, message.message)
          } else if (message.type === 'completed') {
            console.log('[WS-Simulate] Job completed:', jobId)
            jobCompleted = true
            const completed = message.respondents_completed ?? respondentsRequested
            onProgress(completed, 100, message.message || 'AI simulation completed')
            onComplete(completed)
            cleanup()
          } else if (message.type === 'failed') {
            console.log('[WS-Simulate] Job failed:', jobId, message.error)
            jobCompleted = true
            onError(message.error || message.message || 'AI simulation failed')
            cleanup()
          }
          // Ignore ping messages (they still update lastMessageTime)
        } catch {
          // ignore parse errors
        }
      }

      ws.onerror = (e) => {
        console.log('[WS-Simulate] Error:', e)
      }

      ws.onclose = (event) => {
        console.log('[WS-Simulate] Connection closed:', event.code, event.reason)
        ws = null
        
        if (healthCheckInterval) {
          clearInterval(healthCheckInterval)
          healthCheckInterval = null
        }
        
        if (stopped || fallbackToSSE || jobCompleted) return
        
        if (event.code === 1000) return
        
        reconnectWebSocket()
      }
    } catch (e) {
      console.error('[WS-Simulate] Failed to create WebSocket:', e)
      reconnectWebSocket()
    }
  }

  startWebSocket()

  return cleanup
}

/**
 * Copy a study. Creates a new draft study from an existing one.
 * POST /studies/{study_id}/copy
 * When user is in a project, pass projectId to add the copied study to that project.
 * When user is in All Studies, pass nothing (omit project_id from payload).
 * Returns the newly created study (draft).
 */
export async function copyStudy(studyId: string, projectId?: string | null): Promise<StudyListItem> {
  const cleanId = normalizeStudyId(studyId)
  const body = projectId ? { project_id: projectId } : {}
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}/copy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  const text = await res.text().catch(() => '')
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Copy study failed (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }

  // Ensure the copied study is treated as draft and has list shape
  const study = data as StudyListItem
  if (study && typeof study.id === 'string') {
    return { ...study, status: (study.status || 'draft') as StudyListItem['status'] }
  }
  throw new Error('Invalid response from copy study API')
}

/**
 * Delete (dispose) a study.
 * DELETE /studies/{study_id}
 */
export async function deleteStudy(studyId: string): Promise<void> {
  const cleanId = normalizeStudyId(studyId)
  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
  })

  const text = await res.text().catch(() => '')
  let data: any = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { detail: text } }

  if (!res.ok) {
    const msg = (data && (data.detail || data.message)) || text || `Delete study failed (${res.status})`
    throw Object.assign(new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)), { status: res.status, data })
  }
}

// Update Study - Step 2
export interface UpdateStudyPayload {
  type: "grid" | "layer" | "text" | "hybrid" | "video"
  last_step?: number
  main_question: string
  orientation_text: string
  /** Explicit null clears a previously saved layer background when leaving layer studies. */
  background_image_url?: string | null
}

export async function updateStudy(studyId: string, payload: UpdateStudyPayload): Promise<any> {
  const cleanId = normalizeStudyId(studyId)
  // const token = typeof window !== 'undefined' ? localStorage.getItem('access_token') : null
  // if (!token) throw new Error("Authentication token not found")

  // Transform payload to match backend expectations
  // Backend expects 'study_type' but we're sending 'type'
  const backendPayload: any = {
    ...payload,
    study_type: payload.type, // Ensure study_type is set
  }

  console.log('[API] updateStudy - Sending payload:', JSON.stringify(backendPayload, null, 2))

  const res = await fetchWithAuth(`${API_BASE_URL}/studies/${cleanId}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      // "Authorization": `Bearer ${token}`,
    },
    body: JSON.stringify(backendPayload),
  })

  const data = await res.json()
  if (!res.ok) {
    const msg = data?.detail || data?.message || "Failed to update study"

    // Handle case where study is already launched (prevents further editing)
    if (typeof msg === 'string' && msg.toLowerCase().includes('already been launched')) {
      if (typeof window !== 'undefined') {
        alert(msg)
        window.location.href = '/home'
        return {} as any
      }
    }

    console.log('[API] updateStudy error:', data)
    throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg))
  }
  return data
}

// Fire and forget update - runs in background without waiting
export function updateStudyAsync(studyId: string, payload: UpdateStudyPayload) {
  if (typeof window === 'undefined') return
  if (payload.last_step !== undefined) {
    try {
      const current = Number(localStorage.getItem('cs_study_last_step') || 0)
      if (payload.last_step > current) localStorage.setItem('cs_study_last_step', String(payload.last_step))
    } catch { /* ignore */ }
  }
  updateStudy(studyId, payload).catch((err) => {
    console.error("Background study update failed:", err.message)
  })
}
