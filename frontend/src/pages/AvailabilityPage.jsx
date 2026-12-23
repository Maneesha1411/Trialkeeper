import { useCallback } from "react";
import { api } from "../api/client";
import { AvailabilityCalendar } from "../components/AvailabilityCalendar";

export default function AvailabilityPage() {
  const loadSlots = useCallback(() => api.getAvailability(), []);
  const createSlot = useCallback(
    (payload) => api.createAvailability(payload),
    []
  );
  const deleteSlot = useCallback((id) => api.deleteAvailability(id), []);

  return (
    <div>
      <div className="page-header">
        <h1 className="page-title">Availability</h1>
        <p className="page-description">
          Click and drag down on the calendar to choose a time, then click Save
          slot. To change a slot, delete it and add it again.
        </p>
      </div>

      <AvailabilityCalendar
        loadSlots={loadSlots}
        createSlot={createSlot}
        deleteSlot={deleteSlot}
      />
    </div>
  );
}
