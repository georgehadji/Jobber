package screens

import (
	"testing"
	"time"

	"github.com/santifer/jobber/dashboard/internal/model"
)

// calculateWeeksToHire must read the model's injected clock, not the wall clock:
// otherwise any golden or snapshot that shows "Weeks to hire" drifts every week.
func TestCalculateWeeksToHireUsesInjectedClock(t *testing.T) {
	at := func(y int, mo time.Month, d int) func() time.Time {
		return func() time.Time { return time.Date(y, mo, d, 12, 0, 0, 0, time.UTC) }
	}
	m := PipelineModel{hiredApp: model.CareerApplication{Date: "2026-05-20"}}

	m.now = at(2026, time.November, 12) // 176 days
	if got := m.calculateWeeksToHire(); got != 25 {
		t.Fatalf("2026-11-12: got %d weeks, want 25", got)
	}
	// control: a different clock gives a different answer, so the assertion above can fail
	m.now = at(2026, time.December, 15) // 209 days
	if got := m.calculateWeeksToHire(); got != 30 {
		t.Fatalf("2026-12-15: got %d weeks, want 30", got)
	}
}

func TestCalculateWeeksToHireFloorsAndFallbacks(t *testing.T) {
	now := func() time.Time { return time.Date(2026, time.May, 21, 12, 0, 0, 0, time.UTC) }
	cases := []struct {
		date string
		want int
	}{
		{"2026-05-20", 1}, // one day: never below one week
		{"", 1},           // no date recorded
		{"not-a-date", 1}, // unparsable date
	}
	for _, c := range cases {
		m := PipelineModel{hiredApp: model.CareerApplication{Date: c.date}, now: now}
		if got := m.calculateWeeksToHire(); got != c.want {
			t.Errorf("date %q: got %d weeks, want %d", c.date, got, c.want)
		}
	}
	// A model built without a clock (zero value) uses the wall clock: an application 70 days
	// ago is 10 weeks (69-71 days, allowing for time-zone skew, all round to 10). The floor of
	// 1 cannot satisfy this, so the assertion fails if the nil-clock path stops reading now.
	seventyDaysAgo := time.Now().AddDate(0, 0, -70).Format("2006-01-02")
	if got := (PipelineModel{hiredApp: model.CareerApplication{Date: seventyDaysAgo}}).calculateWeeksToHire(); got != 10 {
		t.Errorf("nil clock, applied %s: got %d weeks, want 10", seventyDaysAgo, got)
	}
}
