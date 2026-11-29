// Command GlidePad receives touchpad input from the phone app and
// drives the Windows mouse. See ../pc-app.md.
package main

import (
	"bufio"
	"context"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"time"

	"github.com/mdp/qrterminal/v3"

	"glidepad/internal/handlers"
	"glidepad/internal/input"
	"glidepad/internal/network"
	"glidepad/internal/secure"
	"glidepad/internal/session"
	"glidepad/internal/store"
)

const (
	version    = "0.2.0"
	pairingTTL = 5 * time.Minute
)

func main() {
	port := flag.Int("port", 8765, "port to listen on")
	host := flag.String("host", "", "LAN IPv4 to use (default: auto-detect)")
	pair := flag.Bool("pair", false, "show a pairing QR code at start even if phones are already paired")
	forget := flag.Bool("forget-phones", false, "unpair all phones, then start pairing")
	verbose := flag.Bool("verbose", false, "log dropped messages (never typed text)")
	flag.Parse()

	if err := run(*port, *host, *pair, *forget, *verbose); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

type approvalReq struct {
	name, ip string
	reply    chan bool
	done     chan struct{} // closed when the session stops waiting
}

func run(port int, host string, pairAtStart, forget, verbose bool) error {
	ip, err := pickIP(host)
	if err != nil {
		return err
	}
	in, err := input.New()
	if err != nil {
		return err
	}
	dir, err := store.DefaultDir()
	if err != nil {
		return err
	}
	st, err := store.Open(dir)
	if err != nil {
		return err
	}
	if forget {
		if err := st.ForgetAll(); err != nil {
			return err
		}
	}
	identity, err := st.Identity()
	if err != nil {
		return err
	}
	name, _ := os.Hostname()

	approvals := make(chan approvalReq)
	paired := make(chan string, 1)
	srv := &session.Server{
		Identity: identity,
		Store:    st,
		Name:     name,
		Input:    in,
		Handler:  handlers.New(in),
		Log:      log.New(timestamped{}, "", 0),
		Verbose:  verbose,
		Approve: func(ctx context.Context, name, ip string) bool {
			req := approvalReq{name: name, ip: ip, reply: make(chan bool, 1), done: make(chan struct{})}
			defer close(req.done)
			select {
			case approvals <- req:
			case <-ctx.Done():
				return false
			}
			select {
			case ok := <-req.reply:
				return ok
			case <-ctx.Done():
				return false
			}
		},
		OnPaired: func(name string) {
			select {
			case paired <- name:
			default:
			}
		},
	}

	addr := net.JoinHostPort(ip.String(), strconv.Itoa(port))
	ln, err := net.Listen("tcp4", addr)
	if err != nil {
		return fmt.Errorf("listen on %s (is another copy running?): %w", addr, err)
	}

	u := &screen{tty: enableVT(), name: name, addr: addr, pcKey: identity.Public(), store: st, in: in}

	httpSrv := &http.Server{Handler: srv, ReadHeaderTimeout: 5 * time.Second}
	errc := make(chan error, 1)
	go func() { errc <- httpSrv.Serve(ln) }()

	lines := make(chan string)
	go func() {
		sc := bufio.NewScanner(os.Stdin)
		for sc.Scan() {
			lines <- strings.TrimSpace(strings.ToLower(sc.Text()))
		}
	}()
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt)

	var pairTimer <-chan time.Time
	startPairing := func() error {
		code, until, err := srv.OpenPairing(pairingTTL)
		if err != nil {
			return err
		}
		pairTimer = time.After(time.Until(until))
		u.showPairing(code, until)
		return nil
	}
	if pairAtStart || len(st.Devices()) == 0 {
		if err := startPairing(); err != nil {
			return err
		}
	} else {
		u.showIdle("")
	}

	var pending *approvalReq
	for {
		var pendingDone <-chan struct{}
		if pending != nil {
			pendingDone = pending.done
		}
		select {
		case <-stop:
			fmt.Println("\n Shutting down…")
			srv.Shutdown()
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			_ = httpSrv.Shutdown(ctx)
			return nil

		case err := <-errc:
			if !errors.Is(err, http.ErrServerClosed) {
				return err
			}
			return nil

		case req := <-approvals:
			pending = &req
			fmt.Printf("\a\n ❓ New phone wants to pair: %s (%s)\n", req.name, req.ip)
			fmt.Printf("    Check the phone shows PC key %s.\n", fingerprint(identity.Public()))
			fmt.Printf("    Allow it to control this PC? Type y (allow) or n (decline), then Enter (60 s): ")

		case <-pendingDone:
			fmt.Println("\n    No answer in time: declined.")
			pending = nil

		case line := <-lines:
			switch {
			case pending != nil:
				// Only an explicit answer counts: a stray Enter (or one typed
				// just before the prompt appeared) must not decide anything.
				switch line {
				case "y", "yes":
					pending.reply <- true
					pending = nil
				case "n", "no":
					pending.reply <- false
					fmt.Println("    Declined.")
					pending = nil
				default:
					fmt.Printf("    Please type y (allow) or n (decline) and press Enter: ")
				}
			case line == "p":
				if err := startPairing(); err != nil {
					return err
				}
			}

		case name := <-paired:
			pairTimer = nil
			u.showIdle("✔ Paired " + name + ". The QR code no longer works.")

		case <-pairTimer:
			pairTimer = nil
			srv.ClosePairing()
			u.showIdle("Pairing code expired.")
		}
	}
}

// screen draws the header and the pairing / idle views.
type screen struct {
	tty   bool
	name  string
	addr  string
	pcKey []byte
	store *store.Store
	in    input.Input
}

func (s *screen) header() {
	if s.tty {
		fmt.Print("\x1b[2J\x1b[3J\x1b[H") // clear screen and scrollback: hides an old QR
	}
	w, h := s.in.ScreenSize()
	fmt.Printf("\n GlidePad v%s\n", version)
	fmt.Println(" ─────────────────────────────")
	fmt.Printf(" PC name : %s\n", s.name)
	fmt.Printf(" Address : %s\n", s.addr)
	fmt.Printf(" Screen  : %d × %d\n", w, h)
	fmt.Printf(" PC key  : %s\n\n", fingerprint(s.pcKey))
}

func (s *screen) showPairing(code []byte, until time.Time) {
	s.header()
	fmt.Println(" Scan this with the GlidePad app to pair a phone:")
	fmt.Println()
	qrterminal.GenerateWithConfig(pairingURL(s.addr, s.pcKey, code, s.name), qrterminal.Config{
		Level:          qrterminal.L,
		Writer:         os.Stdout,
		HalfBlocks:     true,
		BlackChar:      qrterminal.BLACK_BLACK,
		WhiteBlackChar: qrterminal.WHITE_BLACK,
		WhiteChar:      qrterminal.WHITE_WHITE,
		BlackWhiteChar: qrterminal.BLACK_WHITE,
		QuietZone:      2,
	})
	fmt.Printf("\n This code works once and expires at %s.\n", until.Format("15:04"))
	fmt.Println(" Don't share it or show it on a screen share.  (Ctrl+C to quit)")
	fmt.Println()
}

func (s *screen) showIdle(msg string) {
	s.header()
	if msg != "" {
		fmt.Printf(" %s\n\n", msg)
	}
	devs := s.store.Devices()
	fmt.Printf(" Paired phones (%d):\n", len(devs))
	for _, d := range devs {
		fmt.Printf("   • %s  (last seen %s)\n", d.Name, d.LastSeen.Local().Format("2006-01-02 15:04"))
	}
	fmt.Println()
	fmt.Println(" Waiting for a paired phone…")
	fmt.Println(" Type p and press Enter to pair a new phone.  (Ctrl+C to quit)")
	fmt.Println()
}

// pairingURL is the QR content: address, PC public key, one-time code, name.
// No reusable secret: the code dies after one pairing or 5 minutes.
func pairingURL(addr string, pcKey, code []byte, name string) string {
	q := url.Values{}
	q.Set("k", secure.B64.EncodeToString(pcKey))
	q.Set("c", secure.B64.EncodeToString(code))
	q.Set("n", name)
	return "ws://" + addr + "/?" + q.Encode()
}

// fingerprint is a short, readable form of the PC key, shown on both the PC
// and the phone so the user can compare them.
func fingerprint(key []byte) string {
	s := strings.ToUpper(hex.EncodeToString(key[:6]))
	return s[:4] + "-" + s[4:8] + "-" + s[8:]
}

func pickIP(host string) (net.IP, error) {
	if host == "" {
		return network.LANIPv4()
	}
	ip := net.ParseIP(host).To4()
	if ip == nil {
		return nil, fmt.Errorf("--host %q is not an IPv4 address", host)
	}
	return ip, nil
}

// timestamped prefixes each log line with [HH:MM:SS].
type timestamped struct{}

func (timestamped) Write(p []byte) (int, error) {
	fmt.Printf(" [%s] %s", time.Now().Format("15:04:05"), p)
	return len(p), nil
}
