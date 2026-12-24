package xph

import (
	"io/fs"
	"net/http"
	"path"
	"strings"
)

// Manifest lists every component of a build, generated as `Manifest`.
type Manifest struct {
	Components []Entry
	Assets     []Asset
	// Files holds the built asset files, embedded in the binary; nil when there are none.
	Files fs.FS
}

// Entry returns the entry of a component.
func (m *Manifest) Entry(id string) (Entry, bool) {
	for _, entry := range m.Components {
		if entry.ID == id {
			return entry, true
		}
	}
	return Entry{}, false
}

// Contains reports whether the manifest has a component.
func (m *Manifest) Contains(id string) bool {
	_, ok := m.Entry(id)
	return ok
}

// IDs returns every component id.
func (m *Manifest) IDs() []string {
	ids := make([]string, len(m.Components))
	for i, entry := range m.Components {
		ids[i] = entry.ID
	}
	return ids
}

// AssetsOf returns the assets a component needs, including its dependencies', in load order.
func (m *Manifest) AssetsOf(id string) ([]Asset, error) {
	entry, ok := m.Entry(id)
	if !ok {
		return nil, NewError("Unknown xph component: " + id)
	}
	assets := make([]Asset, len(entry.Assets))
	for i, index := range entry.Assets {
		assets[i] = m.Assets[index]
	}
	return assets, nil
}

// SubFS returns the subtree of an embedded file system, for generated manifests.
func SubFS(fsys fs.FS, dir string) fs.FS {
	sub, err := fs.Sub(fsys, dir)
	if err != nil {
		panic(err)
	}
	return sub
}

// File is a built asset file.
type File struct {
	// Name is the file name under the build's assets directory.
	Name        string
	ContentType string
	Bytes       []byte
}

var contentTypes = map[string]string{
	".css": "text/css; charset=utf-8",
	".js":  "text/javascript; charset=utf-8",
	".svg": "image/svg+xml",
}

// File returns an embedded asset file by name, such as the last segment of an asset URL.
func (m *Manifest) File(name string) (File, bool) {
	if m.Files == nil || name == "" || strings.ContainsAny(name, `/\`) || !fs.ValidPath(name) {
		return File{}, false
	}
	bytes, err := fs.ReadFile(m.Files, name)
	if err != nil {
		return File{}, false
	}
	contentType, ok := contentTypes[path.Ext(name)]
	if !ok {
		contentType = "application/octet-stream"
	}
	return File{Name: name, ContentType: contentType, Bytes: bytes}, true
}

// Handler serves the embedded asset files by name. Mount it under the config's assetBase:
//
//	mux.Handle("/assets/", http.StripPrefix("/assets/", views.Manifest.Handler()))
func (m *Manifest) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
			return
		}
		file, ok := m.File(strings.TrimPrefix(r.URL.Path, "/"))
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", file.ContentType)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method == http.MethodGet {
			_, _ = w.Write(file.Bytes)
		}
	})
}
