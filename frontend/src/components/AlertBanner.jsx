import { useEffect } from "react";

export function AlertBanner({ type = "error", message, onClose }) {
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => onClose(), 6000);
    return () => clearTimeout(timer);
  }, [message, onClose]);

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
