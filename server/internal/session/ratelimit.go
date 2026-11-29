package session

import "time"

// limiter is a token bucket: rate events per second, up to burst at once.
type limiter struct {
	rate   float64
	burst  float64
	tokens float64
	last   time.Time
	now    func() time.Time
}

func newLimiter(perSecond int, now func() time.Time) *limiter {
	return newBucket(float64(perSecond), float64(perSecond), now)
}

func newBucket(rate, burst float64, now func() time.Time) *limiter {
	return &limiter{rate: rate, burst: burst, tokens: burst, last: now(), now: now}
}

func (l *limiter) allow() bool {
	t := l.now()
	l.tokens = min(l.burst, l.tokens+t.Sub(l.last).Seconds()*l.rate)
	l.last = t
	if l.tokens < 1 {
		return false
	}
	l.tokens--
	return true
}
