package v1

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/sysadminsmedia/homebox/backend/internal/sys/config"
)

// Fork: the backup schedule covers the whole server; with open registration
// every new account owns a collection, so the owner check is not enough.
func TestOffsiteBackupSettings_LockedWhileRegistrationIsOpen(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{}
	cfg.Database.SqlitePath = filepath.Join(dir, "homebox.db") + "?_fk=1"
	status := `{"backup":{"state":"failed","at":1,"detail":"token for drive xyz expired"}}`
	require.NoError(t, os.WriteFile(filepath.Join(dir, offsiteBackupStatusFile), []byte(status), 0o600))

	put := func(ctrl *V1Controller) error {
		r := httptest.NewRequest(http.MethodPut, "/", strings.NewReader(`{"intervalDays":30,"keepMonths":1}`))
		r.Header.Set("Content-Type", "application/json")
		return ctrl.HandleOffsiteBackupSettingsUpdate()(httptest.NewRecorder(), r)
	}
	get := func(ctrl *V1Controller) OffsiteBackupStatus {
		w := httptest.NewRecorder()
		require.NoError(t, ctrl.HandleOffsiteBackupStatus()(w, httptest.NewRequest(http.MethodGet, "/", nil)))
		var out OffsiteBackupStatus
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &out))
		return out
	}

	open := &V1Controller{config: cfg, allowRegistration: true}
	require.Error(t, put(open))
	_, err := os.Stat(filepath.Join(dir, offsiteBackupSettingsFile))
	assert.True(t, os.IsNotExist(err), "nothing written")
	s := get(open)
	assert.False(t, s.SettingsEditable)
	assert.Empty(t, s.Backup.Detail)

	closed := &V1Controller{config: cfg, allowRegistration: false}
	require.NoError(t, put(closed))
	s = get(closed)
	assert.True(t, s.SettingsEditable)
	assert.Equal(t, 30, s.Settings.IntervalDays)
	assert.Equal(t, "token for drive xyz expired", s.Backup.Detail)
}
