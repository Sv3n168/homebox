package repo

import (
	"context"
	"database/sql"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/sysadminsmedia/homebox/backend/internal/data/ent/attachment"
	"github.com/sysadminsmedia/homebox/backend/internal/data/types"
	"gocloud.dev/blob"
)

func TestTrash_MoveRestorePurge(t *testing.T) {
	ctx := context.Background()
	locET := useContainerEntityType(t)
	itemET := useItemEntityType(t)
	tag := useTags(t, 1)[0]

	// Keller > Box > Bohrmaschine (tag, custom field, maintenance entry, photo)
	cellar, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "Keller " + fk.Str(5), EntityTypeID: locET.ID})
	require.NoError(t, err)
	box, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "Box", EntityTypeID: locET.ID, ParentID: cellar.ID})
	require.NoError(t, err)
	drill, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{
		Name: "Bohrmaschine", EntityTypeID: itemET.ID, ParentID: box.ID, TagIDs: []uuid.UUID{tag.ID},
	})
	require.NoError(t, err)
	_, err = tClient.EntityField.Create().SetEntityID(drill.ID).SetName("Akku").SetType("text").SetTextValue("18V").Save(ctx)
	require.NoError(t, err)
	_, err = tRepos.MaintEntry.Create(ctx, tGroup.ID, drill.ID, MaintenanceEntryCreate{
		Name: "Kohlen", CompletedDate: types.DateFromTime(time.Now()),
	})
	require.NoError(t, err)
	photo, err := tRepos.Attachments.Create(ctx, drill.ID,
		ItemCreateAttachment{Title: "Foto", Content: strings.NewReader("jpeg bytes")}, attachment.TypePhoto, true)
	require.NoError(t, err)

	fileExists := func() bool {
		b, err := blob.OpenBucket(ctx, tRepos.Attachments.GetConnString())
		require.NoError(t, err)
		defer func() { _ = b.Close() }()
		ok, err := b.Exists(ctx, tRepos.Attachments.fullPath(photo.Path))
		require.NoError(t, err)
		return ok
	}
	require.True(t, fileExists())

	// Delete the cellar: everything inside goes to the trash with it.
	entry, err := tRepos.Trash.MoveToTrash(ctx, tGroup.ID, cellar.ID)
	require.NoError(t, err)
	assert.Equal(t, 3, entry.EntityCount)
	assert.True(t, entry.IsLocation)
	for _, id := range []uuid.UUID{cellar.ID, box.ID, drill.ID} {
		_, err := tRepos.Entities.GetOneByGroup(ctx, tGroup.ID, id)
		require.Error(t, err, "entity should be gone")
	}
	assert.True(t, fileExists(), "files stay while the entry is in the trash")

	list, err := tRepos.Trash.List(ctx, tGroup.ID)
	require.NoError(t, err)
	require.NotEmpty(t, list)
	assert.Equal(t, entry.ID, list[0].ID)
	assert.Equal(t, cellar.Name, list[0].Name)
	assert.WithinDuration(t, entry.DeletedAt.Add(TrashRetention), list[0].PurgeAt, time.Second)

	// Restore: same IDs, structure, tag, field, maintenance and photo.
	rootID, err := tRepos.Trash.Restore(ctx, tGroup.ID, entry.ID)
	require.NoError(t, err)
	assert.Equal(t, cellar.ID, rootID)
	got, err := tRepos.Entities.GetOneByGroup(ctx, tGroup.ID, drill.ID)
	require.NoError(t, err)
	require.NotNil(t, got.Parent)
	assert.Equal(t, box.ID, got.Parent.ID)
	require.Len(t, got.Tags, 1)
	assert.Equal(t, tag.ID, got.Tags[0].ID)
	require.Len(t, got.Fields, 1)
	assert.Equal(t, "18V", got.Fields[0].TextValue)
	require.Len(t, got.Attachments, 1)
	assert.Equal(t, photo.ID, got.Attachments[0].ID)
	maint, err := tRepos.MaintEntry.GetMaintenanceByItemID(ctx, tGroup.ID, drill.ID, MaintenanceFilters{})
	require.NoError(t, err)
	assert.Len(t, maint, 1)
	boxOut, err := tRepos.Entities.GetOneByGroup(ctx, tGroup.ID, box.ID)
	require.NoError(t, err)
	assert.Equal(t, cellar.ID, boxOut.Parent.ID)

	list, err = tRepos.Trash.List(ctx, tGroup.ID)
	require.NoError(t, err)
	for _, e := range list {
		assert.NotEqual(t, entry.ID, e.ID, "restored entry left the trash")
	}

	// Delete only the drill, then purge it: the photo file goes as well.
	entry, err = tRepos.Trash.MoveToTrash(ctx, tGroup.ID, drill.ID)
	require.NoError(t, err)
	assert.Equal(t, 1, entry.EntityCount)
	assert.Equal(t, "Box", entry.ParentName)
	require.NoError(t, tRepos.Trash.Purge(ctx, tGroup.ID, entry.ID))
	assert.False(t, fileExists())
	_, err = tRepos.Trash.Restore(ctx, tGroup.ID, entry.ID)
	require.Error(t, err)

	// A restored item whose parent was deleted meanwhile comes back without one.
	pen, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "Stift", EntityTypeID: itemET.ID, ParentID: box.ID})
	require.NoError(t, err)
	penEntry, err := tRepos.Trash.MoveToTrash(ctx, tGroup.ID, pen.ID)
	require.NoError(t, err)
	_, err = tRepos.Trash.MoveToTrash(ctx, tGroup.ID, cellar.ID)
	require.NoError(t, err)
	_, err = tRepos.Trash.Restore(ctx, tGroup.ID, penEntry.ID)
	require.NoError(t, err)
	penOut, err := tRepos.Entities.GetOneByGroup(ctx, tGroup.ID, pen.ID)
	require.NoError(t, err)
	assert.Nil(t, penOut.Parent)

	// Entries of another group are invisible.
	_, err = tRepos.Trash.Restore(ctx, uuid.New(), penEntry.ID)
	require.Error(t, err)

	n, err := tRepos.Trash.PurgeAll(ctx, tGroup.ID)
	require.NoError(t, err)
	assert.GreaterOrEqual(t, n, 1)
	_ = tRepos.Entities.Delete(ctx, pen.ID)
}

func TestTrash_ExpiredEntriesArePurged(t *testing.T) {
	ctx := context.Background()
	itemET := useItemEntityType(t)
	item, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "Alt", EntityTypeID: itemET.ID})
	require.NoError(t, err)
	entry, err := tRepos.Trash.MoveToTrash(ctx, tGroup.ID, item.ID)
	require.NoError(t, err)

	_, err = tClient.Sql().ExecContext(ctx, "UPDATE trash_entries SET deleted_at = $1 WHERE id = $2",
		time.Now().UTC().Add(-TrashRetention-time.Hour), entry.ID.String())
	require.NoError(t, err)

	list, err := tRepos.Trash.List(ctx, tGroup.ID)
	require.NoError(t, err)
	for _, e := range list {
		assert.NotEqual(t, entry.ID, e.ID)
	}
}

func TestTrash_SharedFilesAssetIDsAndTemplates(t *testing.T) {
	ctx := context.Background()
	locET := useContainerEntityType(t)
	itemET := useItemEntityType(t)

	// A duplicate shares the photo file with its original.
	orig, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "Akku " + fk.Str(5), EntityTypeID: itemET.ID})
	require.NoError(t, err)
	photo, err := tRepos.Attachments.Create(ctx, orig.ID,
		ItemCreateAttachment{Title: "Foto", Content: strings.NewReader("jpeg")}, attachment.TypePhoto, true)
	require.NoError(t, err)
	dup, err := tRepos.Entities.Duplicate(ctx, tGroup.ID, orig.ID, DuplicateOptions{CopyAttachments: true})
	require.NoError(t, err)

	fileExists := func() bool {
		b, err := blob.OpenBucket(ctx, tRepos.Attachments.GetConnString())
		require.NoError(t, err)
		defer func() { _ = b.Close() }()
		ok, err := b.Exists(ctx, tRepos.Attachments.fullPath(photo.Path))
		require.NoError(t, err)
		return ok
	}

	eOrig, err := tRepos.Trash.MoveToTrash(ctx, tGroup.ID, orig.ID)
	require.NoError(t, err)
	eDup, err := tRepos.Trash.MoveToTrash(ctx, tGroup.ID, dup.ID)
	require.NoError(t, err)
	require.NoError(t, tRepos.Trash.Purge(ctx, tGroup.ID, eOrig.ID))
	assert.True(t, fileExists(), "the duplicate in the trash still needs the file")
	require.NoError(t, tRepos.Trash.Purge(ctx, tGroup.ID, eDup.ID))
	assert.False(t, fileExists())

	// An asset ID handed out again while its owner was in the trash.
	var highest int64
	require.NoError(t, tClient.Sql().QueryRowContext(ctx,
		"SELECT COALESCE(MAX(asset_id), 0) FROM entities WHERE group_entities = $1", tGroup.ID.String()).Scan(&highest))
	old, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "Alt", EntityTypeID: itemET.ID, AssetID: AssetID(highest + 1)})
	require.NoError(t, err)
	eOld, err := tRepos.Trash.MoveToTrash(ctx, tGroup.ID, old.ID)
	require.NoError(t, err)
	newer, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "Neu", EntityTypeID: itemET.ID, AssetID: AssetID(highest + 1)})
	require.NoError(t, err)
	_, err = tRepos.Trash.Restore(ctx, tGroup.ID, eOld.ID)
	require.NoError(t, err)
	oldOut, err := tRepos.Entities.GetOneByGroup(ctx, tGroup.ID, old.ID)
	require.NoError(t, err)
	newOut, err := tRepos.Entities.GetOneByGroup(ctx, tGroup.ID, newer.ID)
	require.NoError(t, err)
	assert.Equal(t, AssetID(highest+1), newOut.AssetID)
	assert.NotEqual(t, newOut.AssetID, oldOut.AssetID)

	// A template's default location comes back with the location.
	shop, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "Werkstatt " + fk.Str(5), EntityTypeID: locET.ID})
	require.NoError(t, err)
	tpl, err := tRepos.EntityTemplates.Create(ctx, tGroup.ID, EntityTemplateCreate{Name: "Werkzeug " + fk.Str(5), DefaultLocationID: shop.ID})
	require.NoError(t, err)
	eShop, err := tRepos.Trash.MoveToTrash(ctx, tGroup.ID, shop.ID)
	require.NoError(t, err)
	_, err = tRepos.Trash.Restore(ctx, tGroup.ID, eShop.ID)
	require.NoError(t, err)
	var loc sql.NullString
	require.NoError(t, tClient.Sql().QueryRowContext(ctx,
		"SELECT entity_template_location FROM entity_templates WHERE id = $1", tpl.ID.String()).Scan(&loc))
	assert.Equal(t, shop.ID.String(), loc.String)

	for _, id := range []uuid.UUID{old.ID, newer.ID, shop.ID} {
		_ = tRepos.Entities.Delete(ctx, id)
	}
}

// Guards the recycle bin against schema changes from upstream: every column
// that points at an entity must be known to the trash code. A new table that
// hangs off entities would otherwise be deleted with the entity (or block the
// delete) and not come back on restore.
func TestTrash_KnowsEveryReferenceToEntities(t *testing.T) {
	ctx := context.Background()
	db := tClient.Sql()
	var probe string
	if err := db.QueryRowContext(ctx, "SELECT name FROM sqlite_master LIMIT 1").Scan(&probe); err != nil {
		t.Skip("not SQLite")
	}

	known := map[string]bool{
		// handled in MoveToTrash/Restore itself
		"entities.entity_children":                  true,
		"entities.entity_location_entities":         true,
		"entity_templates.entity_template_location": true,
	}
	for _, ct := range trashChildTables {
		known[ct.table+"."+ct.column] = true
	}

	tables := queryPairs(t, db, "SELECT name, '' FROM sqlite_master WHERE type = 'table'")
	for _, tbl := range tables {
		for _, fk := range queryPairs(t, db, `SELECT "table", "from" FROM pragma_foreign_key_list($1)`, tbl[0]) {
			if fk[0] == "entities" {
				assert.True(t, known[tbl[0]+"."+fk[1]],
					"%s.%s points at entities but fork_trash.go does not handle it", tbl[0], fk[1])
			}
		}
	}
}

// queryPairs returns the two text columns of every row.
func queryPairs(t *testing.T, db *sql.DB, query string, args ...any) [][2]string {
	t.Helper()
	rows, err := db.QueryContext(context.Background(), query, args...)
	require.NoError(t, err)
	defer func() { _ = rows.Close() }()
	var out [][2]string
	for rows.Next() {
		var p [2]string
		require.NoError(t, rows.Scan(&p[0], &p[1]))
		out = append(out, p)
	}
	require.NoError(t, rows.Err())
	return out
}

// A location override inside the subtree pointing deeper than the item itself
// used to break the restore (foreign key checked before the target existed).
func TestTrash_RestoreOverrideToDeeperLocation(t *testing.T) {
	ctx := context.Background()
	locET := useContainerEntityType(t)
	itemET := useItemEntityType(t)
	l, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "L", EntityTypeID: locET.ID})
	require.NoError(t, err)
	x, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "X", EntityTypeID: itemET.ID, ParentID: l.ID})
	require.NoError(t, err)
	s, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "S", EntityTypeID: locET.ID, ParentID: l.ID})
	require.NoError(t, err)
	s2, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "S2", EntityTypeID: locET.ID, ParentID: s.ID})
	require.NoError(t, err)
	z, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "Z", EntityTypeID: locET.ID, ParentID: s2.ID})
	require.NoError(t, err)
	y, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "Y", EntityTypeID: itemET.ID, ParentID: x.ID, LocationID: z.ID})
	require.NoError(t, err)

	e, err := tRepos.Trash.MoveToTrash(ctx, tGroup.ID, l.ID)
	require.NoError(t, err)
	_, err = tRepos.Trash.Restore(ctx, tGroup.ID, e.ID)
	require.NoError(t, err)

	got, err := tRepos.Entities.GetOneByGroup(ctx, tGroup.ID, y.ID)
	require.NoError(t, err)
	require.NotNil(t, got.LocationID)
	assert.Equal(t, z.ID, *got.LocationID)
}

// Deleting the attachment of a duplicate must keep the file its trashed
// original still needs.
func TestTrash_LiveDeleteKeepsTrashedFile(t *testing.T) {
	ctx := context.Background()
	itemET := useItemEntityType(t)
	orig, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "A " + fk.Str(5), EntityTypeID: itemET.ID})
	require.NoError(t, err)
	photo, err := tRepos.Attachments.Create(ctx, orig.ID,
		ItemCreateAttachment{Title: "Foto", Content: strings.NewReader("jpeg")}, attachment.TypePhoto, true)
	require.NoError(t, err)
	dup, err := tRepos.Entities.Duplicate(ctx, tGroup.ID, orig.ID, DuplicateOptions{CopyAttachments: true})
	require.NoError(t, err)
	_, err = tRepos.Trash.MoveToTrash(ctx, tGroup.ID, orig.ID)
	require.NoError(t, err)
	dupOut, err := tRepos.Entities.GetOneByGroup(ctx, tGroup.ID, dup.ID)
	require.NoError(t, err)
	require.NotEmpty(t, dupOut.Attachments)
	require.NoError(t, tRepos.Attachments.Delete(ctx, tGroup.ID, dupOut.Attachments[0].ID))

	b, err := blob.OpenBucket(ctx, tRepos.Attachments.GetConnString())
	require.NoError(t, err)
	defer func() { _ = b.Close() }()
	ok, err := b.Exists(ctx, tRepos.Attachments.fullPath(photo.Path))
	require.NoError(t, err)
	assert.True(t, ok, "file still needed by the trashed original")
}

// Expired entries of a group nobody opens anymore (deleted group) are purged too.
func TestTrash_PurgeExpiredAll(t *testing.T) {
	ctx := context.Background()
	itemET := useItemEntityType(t)
	item, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "Alt", EntityTypeID: itemET.ID})
	require.NoError(t, err)
	entry, err := tRepos.Trash.MoveToTrash(ctx, tGroup.ID, item.ID)
	require.NoError(t, err)
	gone := uuid.New().String()
	_, err = tClient.Sql().ExecContext(ctx, "UPDATE trash_entries SET deleted_at = $1, group_id = $2 WHERE id = $3",
		time.Now().UTC().Add(-TrashRetention-time.Hour), gone, entry.ID.String())
	require.NoError(t, err)

	require.NoError(t, tRepos.Trash.PurgeExpiredAll(ctx))

	var n int
	require.NoError(t, tClient.Sql().QueryRowContext(ctx, "SELECT COUNT(*) FROM trash_entries WHERE id = $1",
		entry.ID.String()).Scan(&n))
	assert.Equal(t, 0, n)
}

// GroupDelete runs attachment deletes on a transaction client; the trash
// check must not use raw SQL on that client (it panicked).
func TestTrash_GroupDeleteWithAttachment(t *testing.T) {
	ctx := context.Background()
	g, err := tRepos.Groups.GroupCreate(ctx, "del-"+fk.Str(5), uuid.Nil)
	require.NoError(t, err)
	et, err := tRepos.EntityTypes.GetDefault(ctx, g.ID, false)
	require.NoError(t, err)
	item, err := tRepos.Entities.Create(ctx, g.ID, EntityCreate{Name: "Mit Foto", EntityTypeID: et.ID})
	require.NoError(t, err)
	photo, err := tRepos.Attachments.Create(ctx, item.ID,
		ItemCreateAttachment{Title: "Foto", Content: strings.NewReader("jpeg " + fk.Str(10))}, attachment.TypePhoto, true)
	require.NoError(t, err)

	_, err = tRepos.Groups.GroupDelete(ctx, g.ID)
	require.NoError(t, err)

	b, err := blob.OpenBucket(ctx, tRepos.Attachments.GetConnString())
	require.NoError(t, err)
	defer func() { _ = b.Close() }()
	ok, err := b.Exists(ctx, tRepos.Attachments.fullPath(photo.Path))
	require.NoError(t, err)
	assert.False(t, ok, "file of the deleted group is gone")
}
