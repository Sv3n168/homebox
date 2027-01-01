package repo

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/sysadminsmedia/homebox/backend/internal/data/ent"
	"github.com/sysadminsmedia/homebox/backend/internal/data/ent/attachment"
	"github.com/sysadminsmedia/homebox/backend/internal/sys/config"
)

// A database file opened like the app does it: the shared in-memory database of
// the other tests locks differently.
func lockTestRepos(t *testing.T) (*ent.Client, *AllRepos, uuid.UUID) {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()

	client, err := ent.Open("sqlite3", "file:"+filepath.Join(dir, "homebox.db")+
		"?_pragma=busy_timeout=999&_pragma=journal_mode=WAL&_fk=1&_time_format=sqlite")
	require.NoError(t, err)
	t.Cleanup(func() { _ = client.Close() })
	require.NoError(t, client.Schema.Create(ctx))

	repos := New(client, tbus, config.Storage{PrefixPath: "/", ConnString: "file://" + dir},
		"mem://{{ .Topic }}", config.Thumbnail{}, nil)
	g, err := repos.Groups.GroupCreate(ctx, "lock-group", uuid.Nil)
	require.NoError(t, err)
	et, err := client.EntityType.Create().SetName("Item").SetGroupID(g.ID).Save(ctx)
	require.NoError(t, err)
	e, err := client.Entity.Create().SetName("Drill").SetGroupID(g.ID).SetEntityTypeID(et.ID).Save(ctx)
	require.NoError(t, err)
	return client, repos, e.ID
}

// holdWriteLock keeps another writer busy and returns the function that ends it.
func holdWriteLock(t *testing.T, client *ent.Client, id uuid.UUID) func() {
	t.Helper()
	tx, err := client.Tx(context.Background())
	require.NoError(t, err)
	require.NoError(t, tx.Entity.UpdateOneID(id).SetNotes("other writer").Exec(context.Background()))
	return func() { _ = tx.Commit() }
}

func TestAttachmentRepo_Create_WaitsForOtherWriter(t *testing.T) {
	client, repos, id := lockTestRepos(t)
	release := holdWriteLock(t, client, id)
	timer := time.AfterFunc(300*time.Millisecond, release)
	defer timer.Stop()

	got, err := repos.Attachments.Create(context.Background(), id,
		ItemCreateAttachment{Title: "photo.png", Content: strings.NewReader("data")}, attachment.TypePhoto, false)
	require.NoError(t, err)
	require.NotNil(t, got)
	assert.True(t, got.Primary)
	assert.Equal(t, 1, client.Attachment.Query().CountX(context.Background()))
}

func TestAttachmentRepo_Create_ReportsFailedSave(t *testing.T) {
	client, repos, id := lockTestRepos(t)
	release := holdWriteLock(t, client, id)
	defer release()

	// Longer than busy_timeout: nothing is stored, and the caller must hear it.
	got, err := repos.Attachments.Create(context.Background(), id,
		ItemCreateAttachment{Title: "photo.png", Content: strings.NewReader("data")}, attachment.TypePhoto, false)
	require.Error(t, err)
	assert.Nil(t, got)
}
