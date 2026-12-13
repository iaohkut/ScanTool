package traffic

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	xproxy "golang.org/x/net/proxy"
)

// upstreamBridge is an internal loopback-only HTTP CONNECT relay owned by
// Traffic. It shields go-mitmproxy's helper.GetProxyConn from three upstream
// bugs: (1) advertising empty SOCKS5 user/pass auth when no credentials are set
// and panicking on dial failure, (2) rejecting socks5h://, and (3) sending
// URL-escaped credentials in Proxy-Authorization for HTTP/HTTPS upstreams.
type upstreamBridge struct {
	upstream func() *url.URL
	secret   string
	authHdr  string
	ln       net.Listener
	srv      *http.Server
	bridgeU  *url.URL
	closeMu  sync.Once
}

func newUpstreamBridge(upstream func() *url.URL) (*upstreamBridge, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return nil, err
	}
	secret := hex.EncodeToString(buf)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	b := &upstreamBridge{
		upstream: upstream,
		secret:   secret,
		authHdr:  "Basic " + base64.StdEncoding.EncodeToString([]byte("sw:"+secret)),
		ln:       ln,
		bridgeU: &url.URL{
			Scheme: "http",
			User:   url.UserPassword("sw", secret),
			Host:   ln.Addr().String(),
		},
	}
	b.srv = &http.Server{
		Handler:           b,
		ReadHeaderTimeout: 15 * time.Second,
	}
	go func() { _ = b.srv.Serve(ln) }()
	return b, nil
}

func (b *upstreamBridge) url() *url.URL {
	if b == nil {
		return nil
	}
	return b.bridgeU
}

func (b *upstreamBridge) Close() error {
	if b == nil {
		return nil
	}
	var err error
	b.closeMu.Do(func() {
		err = b.srv.Close()
	})
	return err
}

func (b *upstreamBridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	got := r.Header.Get("Proxy-Authorization")
	if subtle.ConstantTimeCompare([]byte(got), []byte(b.authHdr)) != 1 {
		w.Header().Set("Proxy-Authenticate", `Basic realm="scantool-internal"`)
		http.Error(w, "Proxy Authentication Required", http.StatusProxyAuthRequired)
		return
	}
	if r.Method != http.MethodConnect {
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}

	target := r.Host
	if target == "" {
		http.Error(w, "Missing Host", http.StatusBadRequest)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	upConn, err := dialViaUpstream(ctx, b.upstream(), target)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}

	hj, ok := w.(http.Hijacker)
	if !ok {
		_ = upConn.Close()
		http.Error(w, "Hijacking unsupported", http.StatusInternalServerError)
		return
	}
	clientConn, clientBuf, err := hj.Hijack()
	if err != nil {
		_ = upConn.Close()
		return
	}
	if _, err := io.WriteString(clientConn, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		_ = upConn.Close()
		_ = clientConn.Close()
		return
	}

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, _ = io.Copy(upConn, clientBuf)
		if tc, ok := upConn.(interface{ CloseWrite() error }); ok {
			_ = tc.CloseWrite()
		}
	}()
	go func() {
		defer wg.Done()
		_, _ = io.Copy(clientConn, upConn)
		if tc, ok := clientConn.(interface{ CloseWrite() error }); ok {
			_ = tc.CloseWrite()
		}
	}()
	wg.Wait()
	_ = upConn.Close()
	_ = clientConn.Close()
}

func dialViaUpstream(ctx context.Context, u *url.URL, target string) (net.Conn, error) {
	dialer := &net.Dialer{Timeout: 30 * time.Second}
	if u == nil {
		return dialer.DialContext(ctx, "tcp", target)
	}
	switch u.Scheme {
	case "socks5", "socks5h":
		var auth *xproxy.Auth
		if u.User != nil {
			pass, _ := u.User.Password()
			auth = &xproxy.Auth{
				User:     u.User.Username(),
				Password: pass,
			}
		}
		d, err := xproxy.SOCKS5("tcp", u.Host, auth, dialer)
		if err != nil {
			return nil, err
		}
		if cd, ok := d.(xproxy.ContextDialer); ok {
			return cd.DialContext(ctx, "tcp", target)
		}
		return d.Dial("tcp", target)
	case "http", "https":
		conn, err := dialer.DialContext(ctx, "tcp", u.Host)
		if err != nil {
			return nil, err
		}
		if u.Scheme == "https" {
			tlsConn := tls.Client(conn, &tls.Config{
				ServerName:         u.Hostname(),
				InsecureSkipVerify: true, // matches go-mitmproxy SslInsecure=true for upstream routing proxies
			})
			if err := tlsConn.HandshakeContext(ctx); err != nil {
				_ = conn.Close()
				return nil, err
			}
			conn = tlsConn
		}
		req := &http.Request{
			Method: http.MethodConnect,
			URL:    &url.URL{Opaque: target},
			Host:   target,
			Header: make(http.Header),
		}
		if u.User != nil {
			pass, _ := u.User.Password()
			raw := u.User.Username() + ":" + pass
			req.Header.Set("Proxy-Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte(raw)))
		}
		if dl, ok := ctx.Deadline(); ok {
			_ = conn.SetDeadline(dl)
		}
		if err := req.Write(conn); err != nil {
			_ = conn.Close()
			return nil, err
		}
		br := bufio.NewReader(conn)
		resp, err := http.ReadResponse(br, req)
		if err != nil {
			_ = conn.Close()
			return nil, err
		}
		_ = resp.Body.Close()
		_ = conn.SetDeadline(time.Time{})
		if resp.StatusCode != http.StatusOK {
			_, text, ok := strings.Cut(resp.Status, " ")
			_ = conn.Close()
			if !ok || text == "" {
				return nil, errors.New(resp.Status)
			}
			return nil, errors.New(text)
		}
		if br.Buffered() > 0 {
			return &bufferedConn{Conn: conn, r: br}, nil
		}
		return conn, nil
	default:
		return nil, errors.New("unsupported upstream proxy scheme: " + u.Scheme)
	}
}

type bufferedConn struct {
	net.Conn
	r *bufio.Reader
}

func (c *bufferedConn) Read(p []byte) (int, error) { return c.r.Read(p) }
