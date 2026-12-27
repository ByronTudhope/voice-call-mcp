package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"time"
)

// Asterisk gets the public certificate via its read-only configuration mount.
// Only the application receives the key. Reuse the identity across upgrades.
func (m *Manager) ensureMediaIdentity() error {
	cert := m.path("files", "config", "bridge.crt")
	key := m.data(".bridge-media.key")
	now := time.Now()
	current, err := tls.LoadX509KeyPair(cert, key)
	if err == nil && current.Leaf != nil && current.Leaf.VerifyHostname("bridge") == nil &&
		now.After(current.Leaf.NotBefore) && current.Leaf.NotAfter.After(now.AddDate(0, 1, 0)) {
		return nil
	}
	private, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return err
	}
	identity := &x509.Certificate{
		SerialNumber: serial, Subject: pkix.Name{CommonName: "bridge"}, DNSNames: []string{"bridge"},
		NotBefore: now.Add(-time.Hour), NotAfter: now.AddDate(10, 0, 0),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, identity, identity, &private.PublicKey, private)
	if err != nil {
		return err
	}
	secret, err := x509.MarshalPKCS8PrivateKey(private)
	if err != nil {
		return err
	}
	if err = atomicWrite(key, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: secret})); err != nil {
		return err
	}
	return atomicWrite(cert, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
}
