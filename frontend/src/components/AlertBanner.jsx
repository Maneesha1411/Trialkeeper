import { useEffect } from "react";

export function AlertBanner({
  type = "error",
  message,
  onClose,
  autoHideMs = 6000,
}) {
  useEffect(() => {
    if (!message || !autoHideMs) return;
    const timer = setTimeout(() => onClose(), autoHideMs);
    return () => clearTimeout(timer);
  }, [message, onClose, autoHideMs]);

  if (!message) return null;

  const isError = type === "error";

  return (
    <div
      className={`alert ${isError ? "alert-error" : "alert-success"}`}
      role={isError ? "alert" : "status"}
    >
      <span>{message}</span>
      <button
        type="button"
        className="alert-close"
        aria-label={isError ? "Close error message" : "Close success message"}
        onClick={onClose}
      >
        &times;
      </button>
    </div>
  );
}
