import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { EmptyState, ErrorState, LoadingState } from "../components/StatusViews";
import { useAuth } from "../context/AuthContext";

const MAX_TAGS = 50;
const MAX_TAG_LENGTH = 50;

export function ProfilePage() {
  const { updateUser } = useAuth();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [profile, setProfile] = useState(null);

  const [name, setName] = useState("");
  const [skillTags, setSkillTags] = useState([]);
  const [tagInput, setTagInput] = useState("");
  const [tagError, setTagError] = useState("");

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saveSuccess, setSaveSuccess] = useState("");
  const [copiedId, setCopiedId] = useState(false);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const data = await api.getProfile();
      setProfile(data.user);
      setName(data.user.name || "");
      setSkillTags(data.user.skillTags || []);
      updateUser(data.user);
    } catch (err) {
      setLoadError(err.message || "Could not load your profile.");
    } finally {
      setLoading(false);
    }
  }, [updateUser]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  function handleAddTag() {
    setTagError("");
    setSaveSuccess("");

    const trimmed = tagInput.trim();
    if (!trimmed) {
      setTagError("Enter a skill tag before adding.");
      return;
    }

    if (trimmed.length > MAX_TAG_LENGTH) {
      setTagError(`Each skill tag must be at most ${MAX_TAG_LENGTH} characters.`);
      return;
    }

    if (skillTags.length >= MAX_TAGS) {
      setTagError(`You can add at most ${MAX_TAGS} skill tags.`);
      return;
    }

    const isDuplicate = skillTags.some(
      (existing) => existing.toLowerCase() === trimmed.toLowerCase()
    );
    if (isDuplicate) {
      setTagError(`"${trimmed}" is already in your skill tags.`);
      return;
    }

    setSkillTags((prev) => [...prev, trimmed]);
    setTagInput("");
  }

  function handleTagKeyDown(event) {
    if (event.key === "Enter") {
      event.preventDefault();
      handleAddTag();
    }
  }

  function handleRemoveTag(tagToRemove) {
    setSaveSuccess("");
    setTagError("");
    setSkillTags((prev) => prev.filter((tag) => tag !== tagToRemove));
  }

  async function handleCopyCandidateId() {
    if (!profile?.id) return;
    try {
      await navigator.clipboard.writeText(String(profile.id));
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    } catch {
      setCopiedId(false);
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setSaveError("");
    setSaveSuccess("");
    setTagError("");

    const cleanName = name.trim();
    if (!cleanName) {
      setSaveError("Name cannot be empty.");
      return;
    }

    setSaving(true);
    try {
      const data = await api.updateProfile({
        name: cleanName,
        skillTags,
      });
      setProfile(data.user);
      setName(data.user.name || "");
      setSkillTags(data.user.skillTags || []);
      updateUser(data.user);
      setSaveSuccess(data.message || "Profile updated successfully.");
    } catch (err) {
      setSaveError(err.message || "Could not update your profile.");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <LoadingState message="Loading profile..." />;
  }

  if (loadError) {
    return (
      <div className="card">
        <ErrorState message={loadError} onRetry={loadProfile} />
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="card">
        <EmptyState message="Profile data is unavailable." />
      </div>
    );
  }

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Profile</h1>
        <p className="page-description">
          Update your display name and skill tags.
        </p>
      </div>

      <div className="card">
        {saveError && (
          <div className="alert alert-error" role="alert">
            {saveError}
          </div>
        )}

        {saveSuccess && (
          <div className="alert alert-success" role="status">
            {saveSuccess}
          </div>
        )}

        <form className="form-stack" onSubmit={handleSubmit}>
          <div className="form-field">
            <label className="form-label" htmlFor="profile-email">
              Email
            </label>
            <input
              id="profile-email"
              className="form-input"
              type="email"
              value={profile.email}
              disabled
            />
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor="profile-role">
              Role
            </label>
            <input
              id="profile-role"
              className="form-input"
              type="text"
              value={profile.role}
              disabled
              style={{ textTransform: "capitalize" }}
            />
          </div>

          {profile.role === "candidate" && (
            <div className="demo-box" style={{ marginTop: 0 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "var(--space-2)",
                  flexWrap: "wrap",
                }}
              >
                <strong style={{ color: "var(--color-text)" }}>
                  Your candidate ID: {profile.id}
                </strong>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleCopyCandidateId}
                >
                  {copiedId ? "Copied!" : "Copy"}
                </button>
              </div>
              <p className="form-hint" style={{ marginTop: "var(--space-1)" }}>
                Share your registered email or candidate ID with your
                coordinator.
              </p>
            </div>
          )}

          <div className="form-field">
            <label className="form-label" htmlFor="profile-name">
              Name
            </label>
            <input
              id="profile-name"
              className="form-input"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setSaveSuccess("");
              }}
              placeholder="Your name"
              required
            />
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor="profile-skill-input">
              Skill tags ({skillTags.length}/{MAX_TAGS})
            </label>
            <div className="form-row-inline">
              <input
                id="profile-skill-input"
                className="form-input"
                type="text"
                value={tagInput}
                onChange={(e) => {
                  setTagInput(e.target.value);
                  setTagError("");
                }}
                onKeyDown={handleTagKeyDown}
                placeholder="Add a skill (e.g. React)"
                maxLength={MAX_TAG_LENGTH}
              />
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleAddTag}
              >
                Add
              </button>
            </div>
            {tagError ? (
              <p className="form-hint" style={{ color: "var(--color-error)" }}>
                {tagError}
              </p>
            ) : (
              <p className="form-hint">
                Press Enter or click Add. Duplicates are ignored.
              </p>
            )}

            {skillTags.length === 0 ? (
              <EmptyState message="No skill tags yet. Add your first skill above." />
            ) : (
              <div className="tag-list">
                {skillTags.map((tag) => (
                  <span key={tag} className="tag-pill">
                    <span>{tag}</span>
                    <button
                      type="button"
                      className="tag-remove"
                      aria-label={`Remove ${tag}`}
                      onClick={() => handleRemoveTag(tag)}
                    >
                      &times;
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={saving}
            >
              {saving ? "Saving..." : "Save changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
