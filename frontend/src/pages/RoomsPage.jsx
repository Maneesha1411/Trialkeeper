import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { AlertBanner } from "../components/AlertBanner";
import { ConfirmModal } from "../components/ConfirmModal";
import { EmptyState, ErrorState, LoadingState } from "../components/StatusViews";

export function RoomsPage() {
  const [rooms, setRooms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [editingRoomId, setEditingRoomId] = useState(null);
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [capacity, setCapacity] = useState("1");

  const [saving, setSaving] = useState(false);
  const [roomToDelete, setRoomToDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");
  const clearActionError = useCallback(() => setActionError(""), []);
  const clearActionSuccess = useCallback(() => setActionSuccess(""), []);

  const loadRooms = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const data = await api.getRooms();
      setRooms(data.rooms);
    } catch (err) {
      setLoadError(err.message || "Could not load rooms.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRooms();
  }, [loadRooms]);

  function resetForm() {
    setEditingRoomId(null);
    setName("");
    setLocation("");
    setCapacity("1");
  }

  function startEdit(room) {
    clearActionError();
    clearActionSuccess();
    setEditingRoomId(room.id);
    setName(room.name || "");
    setLocation(room.location || "");
    setCapacity(String(room.capacity ?? 1));
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setActionError("");
    setActionSuccess("");

    const cleanName = name.trim();
    const cleanLocation = location.trim();
    const capNum = Number(capacity);

    if (!cleanName) {
      setActionError("Room name is required.");
      return;
    }
    if (!Number.isInteger(capNum) || capNum < 1) {
      setActionError("Capacity must be a positive whole number.");
      return;
    }

    if (editingRoomId) {
      const existing = rooms.find((r) => r.id === editingRoomId);
      if (!existing) return;
      const changes = {};
      if (cleanName !== existing.name) changes.name = cleanName;
      if (cleanLocation !== (existing.location || "")) {
        changes.location = cleanLocation;
      }
      if (capNum !== existing.capacity) changes.capacity = capNum;

      if (Object.keys(changes).length === 0) {
        setActionSuccess("No changes to save.");
        return;
      }

      setSaving(true);
      try {
        const data = await api.updateRoom(editingRoomId, changes);
        setRooms((prev) =>
          prev.map((r) => (r.id === editingRoomId ? data.room : r))
        );
        resetForm();
        setActionSuccess("Room updated.");
      } catch (err) {
        setActionError(err.message || "Could not update room.");
      } finally {
        setSaving(false);
      }
      return;
    }

    setSaving(true);
    try {
      const data = await api.createRoom({
        name: cleanName,
        location: cleanLocation,
        capacity: capNum,
      });
      setRooms((prev) => [...prev, data.room]);
      resetForm();
      setActionSuccess("Room added.");
    } catch (err) {
      setActionError(err.message || "Could not add room.");
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!roomToDelete) return;
    setDeleting(true);
    setActionError("");
    setActionSuccess("");
    try {
      await api.deleteRoom(roomToDelete.id);
      setRooms((prev) => prev.filter((r) => r.id !== roomToDelete.id));
      if (editingRoomId === roomToDelete.id) {
        resetForm();
      }
      setRoomToDelete(null);
      setActionSuccess("Room deleted.");
    } catch (err) {
      setActionError(err.message || "Could not delete room.");
      setRoomToDelete(null);
    } finally {
      setDeleting(false);
    }
  }

  if (loading) {
    return <LoadingState message="Loading rooms..." />;
  }

  if (loadError) {
    return (
      <div className="card">
        <ErrorState message={loadError} onRetry={loadRooms} />
      </div>
    );
  }

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Rooms</h1>
        <p className="page-description">
          Manage interview rooms shared across all events.
        </p>
      </div>

      <AlertBanner
        type="error"
        message={actionError}
        onClose={clearActionError}
      />
      <AlertBanner
        type="success"
        message={actionSuccess}
        onClose={clearActionSuccess}
      />

      <div className="events-grid">
        <div className="card">
          <div
            className="schedule-summary-bar"
            style={{ marginBottom: "var(--space-3)" }}
          >
            <h2 className="card-title" style={{ margin: 0 }}>
              All rooms ({rooms.length})
            </h2>
          </div>
          {rooms.length === 0 ? (
            <EmptyState message="No rooms yet. Add your first room using the form." />
          ) : (
            <div className="config-list">
              {rooms.map((room) => (
                <div
                  key={room.id}
                  className="config-row"
                  style={
                    editingRoomId === room.id
                      ? {
                          borderColor: "var(--color-accent)",
                          background: "var(--color-accent-soft)",
                        }
                      : undefined
                  }
                >
                  <div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "var(--space-2)",
                        flexWrap: "wrap",
                        marginBottom: "var(--space-1)",
                      }}
                    >
                      <strong>{room.name}</strong>
                      <span className="meta-pill">
                        Capacity: {room.capacity}
                      </span>
                    </div>
                    <p className="event-meta">
                      {room.location || "No location specified"}
                    </p>
                  </div>
                  <div className="form-actions-row">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => startEdit(room)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setRoomToDelete(room)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <div
            className="schedule-summary-bar"
            style={{ marginBottom: "var(--space-3)" }}
          >
            <h2 className="card-title" style={{ margin: 0 }}>
              {editingRoomId ? "Edit room" : "Add room"}
            </h2>
            {editingRoomId && <span className="meta-pill">Editing</span>}
          </div>
          <form className="form-stack" onSubmit={handleSubmit}>
            <div className="form-field">
              <label className="form-label" htmlFor="room-name">
                Room name
              </label>
              <input
                id="room-name"
                className="form-input"
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  clearActionError();
                }}
                placeholder="Room A - Cedar"
                required
              />
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor="room-location">
                Location
              </label>
              <input
                id="room-location"
                className="form-input"
                type="text"
                value={location}
                onChange={(e) => {
                  setLocation(e.target.value);
                  clearActionError();
                }}
                placeholder="Floor 3, East Wing"
              />
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor="room-capacity">
                Capacity
              </label>
              <input
                id="room-capacity"
                className="form-input"
                type="number"
                min="1"
                step="1"
                value={capacity}
                onChange={(e) => {
                  setCapacity(e.target.value);
                  clearActionError();
                }}
                required
              />
            </div>

            <div className="form-actions-row">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={saving}
              >
                {saving
                  ? "Saving..."
                  : editingRoomId
                    ? "Save room"
                    : "Add room"}
              </button>
              {editingRoomId && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={resetForm}
                  disabled={saving}
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(roomToDelete)}
        title="Delete room?"
        message={
          roomToDelete ? `Delete "${roomToDelete.name}"?` : ""
        }
        confirmLabel={deleting ? "Deleting..." : "Delete room"}
        busy={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setRoomToDelete(null)}
      />
    </div>
  );
}
