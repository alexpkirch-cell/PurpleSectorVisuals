import type { Metadata } from "next"

export const metadata: Metadata = { title: "Apps | Purple Sector Visuals Admin", robots: { index: false, follow: false } }

// Add new tools here.
const apps = [
  {
    href: "/admin/apps/photo-editor",
    name: "Batch Photo Editor",
    description: "Level, crop and naturally correct a batch of photos.",
  },
]

export default function AppsPage() {
  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-heading text-2xl font-semibold text-foreground">Apps</h1>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {apps.map((app) => (
          <li key={app.href}>
            {/* Plain link: the tool is a full HTML document, not a React page. */}
            <a href={app.href} className="flex h-full flex-col gap-2 rounded-xl border border-border bg-card p-5 transition-colors hover:bg-accent">
              <span className="font-medium text-foreground">{app.name}</span>
              <span className="text-sm text-muted-foreground">{app.description}</span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  )
}
