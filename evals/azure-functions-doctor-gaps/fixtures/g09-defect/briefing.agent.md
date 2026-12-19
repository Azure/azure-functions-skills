---
name: Shift briefing
trigger:
  type: timer_trigger
  args:
    arg_name: timer_payload
    schedule: "0 0 6 * * 1-5"
---

Write a short dispatch handoff. Remind the morning crew to check booked docks,
confirm carrier arrivals, and flag unassigned pickups. Do not invent shipment data.
