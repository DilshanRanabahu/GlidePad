// Package network picks the LAN IPv4 address the phone should connect to.
package network

import (
	"errors"
	"net"
	"strings"
)

// Adapter names that are never the home WiFi/Ethernet the phone is on.
var virtualNames = []string{
	"vethernet", "hyper-v", "wsl", "virtualbox", "vmware", "loopback",
	"tailscale", "zerotier", "docker", "bluetooth", "vpn", "tap-", "tun",
}

// LANIPv4 returns the best guess for this PC's address on the local network.
func LANIPv4() (net.IP, error) {
	// Ask the OS which source address it would use to reach the internet.
	// UDP "dial" sends nothing; it only resolves the route.
	if conn, err := net.Dial("udp4", "192.0.2.1:9"); err == nil {
		ip := conn.LocalAddr().(*net.UDPAddr).IP
		conn.Close()
		if isUsable(ip) {
			return ip, nil
		}
	}

	ifaces, err := net.Interfaces()
	if err != nil {
		return nil, err
	}
	var best net.IP
	bestScore := -1
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 || ifc.Flags&net.FlagLoopback != 0 || isVirtual(ifc.Name) {
			continue
		}
		addrs, _ := ifc.Addrs()
		for _, a := range addrs {
			ipn, ok := a.(*net.IPNet)
			if !ok || !isUsable(ipn.IP) {
				continue
			}
			if s := Score(ipn.IP); s > bestScore {
				best, bestScore = ipn.IP.To4(), s
			}
		}
	}
	if best == nil {
		return nil, errors.New("no LAN IPv4 address found; are you connected to WiFi? use --host")
	}
	return best, nil
}

func isUsable(ip net.IP) bool {
	ip4 := ip.To4()
	return ip4 != nil && !ip4.IsLoopback() && !ip4.IsLinkLocalUnicast() && !ip4.IsUnspecified()
}

func isVirtual(name string) bool {
	n := strings.ToLower(name)
	for _, v := range virtualNames {
		if strings.Contains(n, v) {
			return true
		}
	}
	return false
}

// Score ranks private ranges by how likely they are a home network.
func Score(ip net.IP) int {
	ip4 := ip.To4()
	switch {
	case ip4 == nil:
		return -1
	case ip4[0] == 192 && ip4[1] == 168:
		return 3
	case ip4[0] == 10:
		return 2
	case ip4[0] == 172 && ip4[1] >= 16 && ip4[1] <= 31:
		return 1
	}
	return 0
}
