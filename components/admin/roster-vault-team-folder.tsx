"use client"

import { useState } from "react"
import { FolderOpen } from "lucide-react"
import { toast } from "sonner"

import {
  createRosterVaultPlayerPhoto,
  createRosterVaultTeamPhoto,
  deleteRosterVaultTeamPhoto,
  listRosterVaultTeamPhotosAdmin,
  updateRosterVaultTeamPhotoDisplayName,
} from "@/app/actions/roster-vault"
import { RosterVaultPhotoManager, type CreatedQuickTagPlayer, type QuickTagPlayer, type RosterPhotoPreview } from "@/components/admin/roster-vault-photo-manager"
import { Button } from "@/components/ui/button"

/** The shared folder is the default destination; staged rows may be quick-tagged to a player or create a new one. */
export function RosterVaultTeamFolder({
  teamId,
  photoCount,
  players,
  createPlayerFromName,
}: {
  teamId: string
  photoCount?: number
  players: QuickTagPlayer[]
  createPlayerFromName: (displayName: string) => Promise<CreatedQuickTagPlayer>
}) {
  const [open, setOpen] = useState(false)
  const [photos, setPhotos] = useState<RosterPhotoPreview[] | null>(null)

  async function toggle() {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    if (photos) return
    try {
      setPhotos(await listRosterVaultTeamPhotosAdmin(teamId))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load the team folder")
      setOpen(false)
    }
  }

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5" aria-labelledby="roster-team-folder-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="roster-team-folder-heading" className="font-heading text-base font-semibold text-foreground">Shared team folder</h2>
          <p className="mt-1 text-xs text-muted-foreground">Bulk-upload photos directly to the shared folder, or assign individual files to a player in the upload list.</p>
        </div>
        <Button type="button" size="sm" variant={open ? "secondary" : "outline"} onClick={() => void toggle()} aria-expanded={open}>
          <FolderOpen data-icon="inline-start" />
          {open ? "Hide uploader" : photoCount ? `Manage photos (${photoCount})` : "Upload photos"}
        </Button>
      </div>

      {open ? (
        photos === null ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Loading shared gallery…</p>
        ) : (
          <RosterVaultPhotoManager
            ownerKey={`team-${teamId}`}
            storagePrefix={`teams/${teamId}`}
            players={players}
            createPlayerFromName={createPlayerFromName}
            heading="Shared team folder images"
            photos={photos}
            onPhotosChange={setPhotos}
            createRecord={(input) => createRosterVaultTeamPhoto({ teamId, ...input })}
            createRecordForPlayer={(playerId, input) => createRosterVaultPlayerPhoto({ playerId, ...input })}
            updateRecord={updateRosterVaultTeamPhotoDisplayName}
            deleteRecord={deleteRosterVaultTeamPhoto}
            reload={() => listRosterVaultTeamPhotosAdmin(teamId)}
          />
        )
      ) : null}
    </section>
  )
}
