package repo

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

// Fork: a location moved below one of its own descendants forms a cycle and
// the whole branch vanishes from the tree. Both write paths must refuse it.
func TestEntities_LocationCannotMoveBelowItself(t *testing.T) {
	ctx := context.Background()
	locET := useContainerEntityType(t)

	l, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "L", EntityTypeID: locET.ID})
	require.NoError(t, err)
	s, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "S", EntityTypeID: locET.ID, ParentID: l.ID})
	require.NoError(t, err)
	s2, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "S2", EntityTypeID: locET.ID, ParentID: s.ID})
	require.NoError(t, err)
	other, err := tRepos.Entities.Create(ctx, tGroup.ID, EntityCreate{Name: "O", EntityTypeID: locET.ID})
	require.NoError(t, err)

	for _, target := range []EntityOut{l, s, s2} {
		_, err = tRepos.Entities.UpdateByGroup(ctx, tGroup.ID, EntityUpdate{
			ID: l.ID, Name: l.Name, EntityTypeID: locET.ID, ParentID: target.ID,
		})
		require.Error(t, err, "update under %s", target.Name)

		err = tRepos.Entities.Patch(ctx, tGroup.ID, l.ID, EntityPatch{ParentID: target.ID})
		require.Error(t, err, "patch under %s", target.Name)
	}

	got, err := tRepos.Entities.GetOneByGroup(ctx, tGroup.ID, l.ID)
	require.NoError(t, err)
	require.Nil(t, got.Parent)

	// Moving elsewhere still works.
	_, err = tRepos.Entities.UpdateByGroup(ctx, tGroup.ID, EntityUpdate{
		ID: s2.ID, Name: s2.Name, EntityTypeID: locET.ID, ParentID: other.ID,
	})
	require.NoError(t, err)
	require.NoError(t, tRepos.Entities.Patch(ctx, tGroup.ID, s.ID, EntityPatch{ParentID: other.ID}))
}
