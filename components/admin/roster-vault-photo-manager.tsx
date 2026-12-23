"use client"

import { useEffect, useRef, useState, useTransition, type DragEvent } from "react"
import { ImagePlus, LoaderCircle, Trash2, Upload } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { createClient } from "@/lib/supabase/client"
import { prepareImage, runPool } from "@/lib/vault-photo-upload"
import { cn } from "@/lib/utils"

const BUCKET = "roster-vault-media"
const MAX_FILE_SIZE = 50 * 1024 * 1024
const MAX_FILES_PER_BATCH = 500
const UPLOAD_CONCURRENCY = 3
const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
}

export type RosterPhotoPreview = {
  id: string
  original_filename: string
  display_name: string
  alt_text: string
  image_url: string
  sort_order: number
}

export type QuickTagPlayer = { id: string; display_name: string; jersey_number: string }
export type CreatedQuickTagPlayer = { playerId: string; username: string; passcode: string }
type Destination = "shared" | "new-player" | `player:${string}`
type StagedPhoto = {
  id: string
  file: File
  previewUrl: string
  parsedName: string
  displayName: string
  destination: Destination
  error?: string
}
type UploadRecord = { originalPath: string; thumbPath: string | null; originalFilename: string; displayName: string }

function parseFilename(fileName: string) {
  const originalName = fileName.split(/[\\/]/).pop() || fileName
  let stem = originalName.replace(/\.[^.]+$/, "")
  let previous = ""
  while (stem !== previous) {
    previous = stem
    stem = stem.replace(/(?:[_-]\s*\d+|\s*\(\s*\d+\s*\))\s*$/, "").trim()
  }
  return stem.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || originalName.replace(/\.[^.]+$/, "") || "Gallery photo"
}

function normalizeMatch(value: string) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
}

function matchPlayer(parsedName: string, players: QuickTagPlayer[]) {
  const candidate = normalizeMatch(parsedName)
  if (!candidate) return null
  for (const player of players) {
    const playerName = normalizeMatch(player.display_name)
    const jersey = normalizeMatch(player.jersey_number.replace(/^#/, ""))
    if (candidate === playerName || (jersey && candidate === jersey)) return player
    const words = candidate.split(" ")
    for (let index = 0; index < words.length; index += 1) {
      if (jersey && words[index] === jersey && normalizeMatch(words.filter((_, i) => i !== index).join(" ")) === playerName) return player
    }
  }
  return null
}

function photoLabelFromFile(fileName: string) {
  return parseFilename(fileName).slice(0, 160) || "Gallery photo"
}

function makeFilenameId(file: File) {
  return `${file.name}:${file.size}:${file.lastModified}:${crypto.randomUUID()}`
}

/** Stages single, clean originals; admins can edit labels, match players, or create players before uploading. */
export function RosterVaultPhotoManager({
  ownerKey,
  storagePrefix,
  fixedPlayerId,
  players = [],
  heading = "Private gallery images",
  description = "Choose or drop multiple original photos. Review filenames, edit each display label, and optionally assign photos to players before uploading.",
  photos,
  onPhotosChange,
  createRecord,
  createRecordForPlayer,
  createPlayerFromName,
  updateRecord,
  deleteRecord,
  reload,
}: {
  ownerKey: string
  /** Default folder, normally this team's shared gallery or one selected player's folder. */
  storagePrefix: string
  fixedPlayerId?: string
  players?: QuickTagPlayer[]
  heading?: string
  description?: string
  photos: RosterPhotoPreview[]
  onPhotosChange: (photos: RosterPhotoPreview[]) => void
  createRecord: (input: UploadRecord) => Promise<unknown>
  createRecordForPlayer?: (playerId: string, input: UploadRecord) => Promise<unknown>
  createPlayerFromName?: (displayName: string) => Promise<CreatedQuickTagPlayer>
  updateRecord: (id: string, displayName: string) => Promise<void>
  deleteRecord: (id: string) => Promise<void>
  reload: () => Promise<RosterPhotoPreview[]>
}) {
  const [pending, startTransition] = useTransition()
  const [progress, setProgress] = useState<{ done: number; total: number; phase: "creating" | "uploading" } | null>(null)
  const [staged, setStaged] = useState<StagedPhoto[]>([])
  const [savingLabelId, setSavingLabelId] = useState<string | null>(null)
  const stagedRef = useRef<StagedPhoto[]>([])
  const uploading = progress !== null
  const canTag = !fixedPlayerId && Boolean(createRecordForPlayer)

  useEffect(() => {
    stagedRef.current = staged
  }, [staged])

  useEffect(() => () => {
    stagedRef.current.forEach((photo) => URL.revokeObjectURL(photo.previewUrl))
  }, [])

  function updateStagedList(update: (current: StagedPhoto[]) => StagedPhoto[]) {
    const next = update(stagedRef.current)
    stagedRef.current = next
    setStaged(next)
  }

  function stageFiles(incoming: File[]) {
    const valid = incoming.filter((file) => Object.hasOwn(IMAGE_EXTENSIONS, file.type) && file.size > 0 && file.size <= MAX_FILE_SIZE)
    if (valid.length !== incoming.length) toast.error(`${incoming.length - valid.length} file(s) skipped. Choose JPEG, PNG, or WebP images up to 50 MB each.`)
    if (valid.length === 0) return

    const available = MAX_FILES_PER_BATCH - stagedRef.current.length
    if (available <= 0) {
      toast.error(`Upload up to ${MAX_FILES_PER_BATCH} images per batch.`)
      return
    }
    if (valid.length > available) toast.error(`Only the first ${available} additional images were added. Upload up to ${MAX_FILES_PER_BATCH} per batch.`)
    const added = valid.slice(0, available).map((file): StagedPhoto => {
      const parsedName = photoLabelFromFile(file.name)
      const matched = matchPlayer(parsedName, players)
      return {
        id: makeFilenameId(file),
        file,
        previewUrl: URL.createObjectURL(file),
        parsedName,
        displayName: parsedName,
        destination: fixedPlayerId ? `player:${fixedPlayerId}` : matched ? `player:${matched.id}` : "shared",
      }
    })
    const next = [...stagedRef.current, ...added]
    stagedRef.current = next
    setStaged(next)
  }

  function removeStaged(id: string) {
    const removed = stagedRef.current.find((item) => item.id === id)
    if (removed) URL.revokeObjectURL(removed.previewUrl)
    const next = stagedRef.current.filter((item) => item.id !== id)
    stagedRef.current = next
    setStaged(next)
  }

  function updateStaged(id: string, update: Partial<Pick<StagedPhoto, "displayName" | "destination">>) {
    updateStagedList((current) => current.map((photo) => photo.id === id ? { ...photo, ...update, error: undefined } : photo))
  }

  function handleDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault()
    event.currentTarget.dataset.dragging = "false"
    if (!uploading && !pending) stageFiles(Array.from(event.dataTransfer.files))
  }

  async function uploadAll() {
    if (staged.length === 0 || uploading || pending) return
    const invalid = staged.filter((photo) => !photo.displayName.trim())
    if (invalid.length) {
      const ids = new Set(invalid.map((photo) => photo.id))
      updateStagedList((current) => current.map((photo) => ids.has(photo.id) ? { ...photo, error: "Enter a photo label." } : photo))
      toast.error("Every staged photo needs a display label.")
      return
    }

    const playerIdsByName = new Map<string, CreatedQuickTagPlayer>()
    const playerCreateFailures = new Map<string, string>()
    const rowsToCreate = canTag ? staged.filter((photo) => photo.destination === "new-player") : []
    if (rowsToCreate.length) {
      setProgress({ done: 0, total: rowsToCreate.length, phase: "creating" })
      const uniqueNames = [...new Map(rowsToCreate.map((photo) => [normalizeMatch(photo.parsedName), photo.parsedName.trim()])).entries()]
      for (const [key, playerName] of uniqueNames) {
        try {
          const created = await createPlayerFromName!(playerName)
          playerIdsByName.set(key, created)
          toast.success(`Created ${created.username}. Player passcode: ${created.passcode}`, { duration: 15000 })
        } catch (error) {
          playerCreateFailures.set(key, error instanceof Error ? error.message : "Could not create this player.")
        }
        setProgress((current) => current ? { ...current, done: current.done + 1 } : current)
      }
    }

    const failedIds = new Set<string>()
    const errorsById = new Map<string, string>()
    const uploads = staged.flatMap((photo) => {
      let destination: { playerId: string | null }
      if (fixedPlayerId) {
        destination = { playerId: fixedPlayerId }
      } else if (!canTag || photo.destination === "shared") {
        destination = { playerId: null }
      } else if (photo.destination.startsWith("player:")) {
        destination = { playerId: photo.destination.slice("player:".length) }
      } else {
        const key = normalizeMatch(photo.parsedName)
        const created = playerIdsByName.get(key)
        if (!created) {
          failedIds.add(photo.id)
          errorsById.set(photo.id, playerCreateFailures.get(key) ?? "Could not create this player.")
          return []
        }
        destination = { playerId: created.playerId }
      }
      return [{ photo, destination }]
    })

    if (uploads.length === 0) {
      setProgress(null)
      updateStagedList((current) => current.map((photo) => errorsById.has(photo.id) ? { ...photo, error: errorsById.get(photo.id) } : photo))
      toast.error("No photos could be uploaded. Fix the player assignments and try again.")
      return
    }

    setProgress({ done: 0, total: uploads.length, phase: "uploading" })
    const supabase = createClient()
    const succeededIds = new Set<string>()

    await runPool(uploads, UPLOAD_CONCURRENCY, async ({ photo, destination }) => {
      const id = crypto.randomUUID()
      const prefix = destination.playerId ?? storagePrefix
      const originalPath = `${prefix}/${id}-original.${IMAGE_EXTENSIONS[photo.file.type]}`
      const thumbPath = `${prefix}/${id}-thumb.jpg`
      const uploadedPaths: string[] = []
      try {
        const prepared = await prepareImage(photo.file)
        const original = await supabase.storage.from(BUCKET).upload(originalPath, photo.file, { contentType: photo.file.type, upsert: false })
        if (original.error) throw new Error(original.error.message)
        uploadedPaths.push(originalPath)

        let savedThumbPath: string | null = null
        if (prepared.thumb) {
          const thumb = await supabase.storage.from(BUCKET).upload(thumbPath, prepared.thumb, { contentType: "image/jpeg", upsert: false })
          if (thumb.error) throw new Error(thumb.error.message)
          uploadedPaths.push(thumbPath)
          savedThumbPath = thumbPath
        }

        const record = {
          originalPath,
          thumbPath: savedThumbPath,
          originalFilename: photo.file.name,
          displayName: photo.displayName.trim(),
        }
        if (destination.playerId && !fixedPlayerId) {
          if (!createRecordForPlayer) throw new Error("Player photo assignment is not available.")
          await createRecordForPlayer(destination.playerId, record)
        } else {
          await createRecord(record)
        }
        succeededIds.add(photo.id)
      } catch (error) {
        failedIds.add(photo.id)
        errorsById.set(photo.id, error instanceof Error ? error.message : "Could not upload this photo.")
        if (uploadedPaths.length) await supabase.storage.from(BUCKET).remove(uploadedPaths)
        console.error("[v0] roster photo upload failed:", photo.file.name, error)
      } finally {
        setProgress((current) => current ? { ...current, done: current.done + 1 } : current)
      }
    })

    setProgress(null)
    const remaining = stagedRef.current.filter((photo) => !succeededIds.has(photo.id)).map((photo) => errorsById.has(photo.id) ? { ...photo, error: errorsById.get(photo.id) } : photo)
    stagedRef.current.filter((photo) => succeededIds.has(photo.id)).forEach((photo) => URL.revokeObjectURL(photo.previewUrl))
    stagedRef.current = remaining
    setStaged(remaining)
    try {
      onPhotosChange(await reload())
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Uploads finished, but the gallery list could not refresh.")
    }
    if (succeededIds.size > 0) toast.success(`${succeededIds.size} photo${succeededIds.size === 1 ? "" : "s"} uploaded`)
    if (failedIds.size > 0) toast.error(`${failedIds.size} photo${failedIds.size === 1 ? "" : "s"} failed. Failed rows remain staged for retry.`)
  }

  function savePhotoLabel(photo: RosterPhotoPreview, displayName: string) {
    const clean = displayName.trim()
    if (!clean || clean === photo.display_name) return
    setSavingLabelId(photo.id)
    void updateRecord(photo.id, clean)
      .then(() => {
        onPhotosChange(photos.map((item) => item.id === photo.id ? { ...item, display_name: clean, alt_text: clean } : item))
        toast.success("Photo label saved")
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : "Could not save the photo label"))
      .finally(() => setSavingLabelId(null))
  }

  function removePhoto(photo: RosterPhotoPreview) {
    startTransition(async () => {
      try {
        await deleteRecord(photo.id)
        onPhotosChange(photos.filter((item) => item.id !== photo.id))
        toast.success("Gallery photo removed")
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not remove gallery photo")
      }
    })
  }

  const percent = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-background/40 p-4" aria-labelledby={`gallery-photos-${ownerKey}`}>
      <div>
        <h3 id={`gallery-photos-${ownerKey}`} className="font-heading text-sm font-semibold text-foreground">{heading}</h3>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>

      <label
        htmlFor={`bulk-photo-input-${ownerKey}`}
        onDragOver={(event) => {
          event.preventDefault()
          if (!uploading && !pending) event.currentTarget.dataset.dragging = "true"
        }}
        onDragLeave={(event) => { event.currentTarget.dataset.dragging = "false" }}
        onDrop={handleDrop}
        className={cn(
          "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card/50 px-5 py-8 text-center transition-colors hover:border-primary/60 hover:bg-muted/30 data-[dragging=true]:border-primary data-[dragging=true]:bg-primary/5",
          (uploading || pending) && "cursor-not-allowed opacity-60",
        )}
      >
        <ImagePlus className="size-7 text-muted-foreground" aria-hidden="true" />
        <span className="text-sm font-medium text-foreground">Drop photos here or choose files</span>
        <span className="max-w-lg text-xs leading-relaxed text-muted-foreground">Select up to {MAX_FILES_PER_BATCH} images at once. Review their labels and player destinations, then upload them together.</span>
        <input
          id={`bulk-photo-input-${ownerKey}`}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          disabled={uploading || pending}
          className="sr-only"
          onChange={(event) => {
            stageFiles(Array.from(event.target.files ?? []))
            event.target.value = ""
          }}
        />
      </label>

      {staged.length > 0 ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <h4 className="text-sm font-semibold text-foreground">Staged photos ({staged.length})</h4>
            <Button type="button" size="sm" onClick={() => void uploadAll()} disabled={uploading || pending || savingLabelId !== null}>
              {uploading ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <Upload className="size-4" aria-hidden="true" />}
              {progress?.phase === "creating" ? "Creating players…" : progress?.phase === "uploading" ? `Uploading ${progress.done}/${progress.total}…` : `Upload All (${staged.length})`}
            </Button>
          </div>
          <ul className="grid gap-2" aria-label="Staged photos">
            {staged.map((photo) => (
              <li key={photo.id} className="grid gap-3 rounded-lg border border-border bg-card p-3 sm:grid-cols-[5rem_minmax(0,1fr)_minmax(14rem,0.8fr)_auto] sm:items-center">
                {/* eslint-disable-next-line @next/next/no-img-element -- local object URL for the pre-upload staging preview */}
                <img src={photo.previewUrl} alt="" className="size-20 rounded-md border border-border object-cover" />
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-foreground" title={photo.file.name}>{photo.file.name}</p>
                  <p className="mt-1 text-[0.65rem] text-muted-foreground">{(photo.file.size / (1024 * 1024)).toFixed(1)} MB</p>
                  <Input
                    aria-label={`Display label for ${photo.file.name}`}
                    value={photo.displayName}
                    maxLength={160}
                    onChange={(event) => updateStaged(photo.id, { displayName: event.target.value })}
                    className="mt-2 h-8"
                  />
                  {photo.error ? <p role="alert" className="mt-1 text-xs text-destructive">{photo.error}</p> : null}
                </div>
                {canTag ? (
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor={`photo-destination-${photo.id}`} className="text-xs text-muted-foreground">Matched player / destination</label>
                    <select
                      id={`photo-destination-${photo.id}`}
                      value={photo.destination}
                      onChange={(event) => updateStaged(photo.id, { destination: event.target.value as Destination })}
                      disabled={uploading || pending}
                      className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm text-foreground focus-visible:border-ring focus-visible:outline-none disabled:opacity-50"
                    >
                      <option value="shared">Shared team folder</option>
                      {players.map((player) => <option key={player.id} value={`player:${player.id}`}>{player.display_name} · #{player.jersey_number}</option>)}
                      {createPlayerFromName && photo.parsedName.trim() && !matchPlayer(photo.parsedName, players) ? <option value="new-player">Create player from “{photo.parsedName}”</option> : null}
                    </select>
                  </div>
                ) : null}
                <Button type="button" variant="ghost" size="icon-sm" onClick={() => removeStaged(photo.id)} disabled={uploading || pending} aria-label={`Remove staged file ${photo.file.name}`}>
                  <Trash2 className="size-4" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {progress ? (
        <div className="flex flex-col gap-1.5" aria-live="polite">
          <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Gallery upload progress" className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary transition-[width] duration-200" style={{ width: `${percent}%` }} />
          </div>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            {progress.phase === "creating" ? `Creating player accounts ${progress.done} of ${progress.total}` : `Uploaded ${progress.done} of ${progress.total}`}
          </p>
        </div>
      ) : null}

      {photos.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-7 text-center text-sm text-muted-foreground">No gallery images yet.</p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" aria-label="Uploaded gallery photos">
          {photos.map((photo) => (
            <li key={photo.id} className="group relative flex flex-col gap-2 overflow-hidden rounded-lg border border-border bg-card p-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- one-hour signed private image URL */}
              <img src={photo.image_url} alt={photo.display_name || "Gallery photo"} className="aspect-square w-full rounded-md object-cover" loading="lazy" />
              <p className="truncate text-[0.65rem] text-muted-foreground" title={photo.original_filename}>{photo.original_filename}</p>
              <Input
                aria-label={`Display label for ${photo.original_filename}`}
                key={`${photo.id}-${photo.display_name}`}
                defaultValue={photo.display_name}
                maxLength={160}
                onBlur={(event) => savePhotoLabel(photo, event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault()
                    event.currentTarget.blur()
                  }
                }}
                className="h-8 text-xs"
                disabled={savingLabelId === photo.id || pending || uploading}
              />
              <Button type="button" variant="destructive" size="icon-sm" onClick={() => removePhoto(photo)} disabled={pending || uploading || savingLabelId === photo.id} aria-label={`Remove ${photo.display_name || photo.original_filename}`} className="absolute right-3 top-3 opacity-100 shadow-md sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100">
                <Trash2 className="size-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
