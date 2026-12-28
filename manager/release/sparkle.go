package release

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/xml"
	"io"
	"strconv"
	"strings"
)

// SparkleFeedLimit bounds the single-package feed before parsing its XML.
const SparkleFeedLimit = 16 << 10

type sparkleFeed struct {
	XMLName  xml.Name `xml:"rss"`
	Channels []struct {
		BundleIdentifier string `xml:"http://www.andymatuschak.org/xml-namespaces/sparkle bundleIdentifier"`
		Items            []struct {
			Version      string `xml:"http://www.andymatuschak.org/xml-namespaces/sparkle version"`
			ShortVersion string `xml:"http://www.andymatuschak.org/xml-namespaces/sparkle shortVersionString"`
			Enclosures   []struct {
				URL              string `xml:"url,attr"`
				Length           string `xml:"length,attr"`
				Signature        string `xml:"http://www.andymatuschak.org/xml-namespaces/sparkle edSignature,attr"`
				InstallationType string `xml:"http://www.andymatuschak.org/xml-namespaces/sparkle installationType,attr"`
			} `xml:"enclosure"`
		} `xml:"item"`
	} `xml:"channel"`
}

// Check that the appcast is a single update for the same package the manager
// verifies. Sparkle independently verifies its own appcast and package signatures.
func (p Package) validSparkleFeed(managerVersion string) bool {
	if p.OS != "darwin" || p.Format != "pkg" {
		return false
	}
	body, signature := splitSparkleFeed(p.SparkleFeed)
	if signature == nil {
		return false
	}
	var feed sparkleFeed
	reader := xml.NewDecoder(strings.NewReader(body))
	var enclosures, roots, nesting int
	for {
		token, err := reader.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return false
		}
		switch element := token.(type) {
		case xml.Directive:
			return false
		case xml.StartElement:
			if nesting == 0 {
				roots++
			}
			nesting++
			if element.Name.Local == "enclosure" {
				enclosures++
			}
		case xml.EndElement:
			nesting--
		}
	}
	if roots != 1 || enclosures != 1 || xml.Unmarshal([]byte(body), &feed) != nil || len(feed.Channels) != 1 {
		return false
	}
	channel := feed.Channels[0]
	if len(channel.Items) != 1 || channel.BundleIdentifier != "com.voicecallmcp.app" {
		return false
	}
	item := channel.Items[0]
	if strings.TrimSpace(item.Version) == "" || item.ShortVersion != managerVersion || len(item.Enclosures) != 1 {
		return false
	}
	enclosure := item.Enclosures[0]
	length, lengthErr := strconv.ParseInt(enclosure.Length, 10, 64)
	return enclosure.URL == p.URL && enclosure.InstallationType == "package" && lengthErr == nil && length == p.Size && decodeSparkleSignature(enclosure.Signature) != nil
}

func decodeSparkleSignature(text string) []byte {
	signature, err := base64.StdEncoding.Strict().DecodeString(text)
	if err != nil || len(signature) != ed25519.SignatureSize {
		return nil
	}
	return signature
}

func splitSparkleFeed(feed string) (string, []byte) {
	if len(feed) > SparkleFeedLimit {
		return "", nil
	}
	body, trailer, ok := strings.Cut(feed, "<!-- sparkle-signatures:\n")
	lines := strings.Split(strings.TrimSuffix(trailer, "\n"), "\n")
	if !ok || len(lines) != 3 || lines[2] != "-->" || lines[1] != "length: "+strconv.Itoa(len(body)) {
		return "", nil
	}
	text, ok := strings.CutPrefix(lines[0], "edSignature: ")
	if !ok {
		return "", nil
	}
	return body, decodeSparkleSignature(text)
}

// VerifySparkleFeed checks the additional platform-native signature before publishing.
func (p Package) VerifySparkleFeed(key ed25519.PublicKey) bool {
	body, signature := splitSparkleFeed(p.SparkleFeed)
	return len(key) == ed25519.PublicKeySize && signature != nil && ed25519.Verify(key, []byte(body), signature)
}
