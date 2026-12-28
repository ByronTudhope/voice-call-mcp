package native

import (
	"encoding/xml"
	"errors"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// SparklePackageURL checks that the single-item appcast refers to the actual
// verified package. Sparkle verifies the appcast and package signatures itself.
func SparklePackageURL(file, appcast string) (string, error) {
	invalid := errors.New("the signed Sparkle feed does not describe the selected package")
	if len(appcast) > 16<<10 {
		return "", invalid
	}
	var feed struct {
		XMLName xml.Name `xml:"rss"`
		Channel struct {
			Bundle string `xml:"http://www.andymatuschak.org/xml-namespaces/sparkle bundleIdentifier"`
			Items  []struct {
				Enclosure []struct {
					URL    string `xml:"url,attr"`
					Length int64  `xml:"length,attr"`
					Kind   string `xml:"http://www.andymatuschak.org/xml-namespaces/sparkle installationType,attr"`
				} `xml:"enclosure"`
			} `xml:"item"`
		} `xml:"channel"`
	}
	if xml.Unmarshal([]byte(appcast), &feed) != nil || feed.Channel.Bundle != "com.voicecallmcp.app" ||
		len(feed.Channel.Items) != 1 || len(feed.Channel.Items[0].Enclosure) != 1 {
		return "", invalid
	}
	item := feed.Channel.Items[0].Enclosure[0]
	address, err := url.Parse(item.URL)
	info, statErr := os.Lstat(file)
	if err != nil || statErr != nil || !info.Mode().IsRegular() || address.Scheme != "https" || address.Host != "github.com" ||
		address.User != nil || address.RawQuery != "" || address.Fragment != "" || !strings.Contains(address.Path, "/releases/download/") ||
		item.Kind != "package" || !wantedExtension(file, ".pkg") || path.Base(address.Path) != filepath.Base(file) || item.Length != info.Size() {
		return "", invalid
	}
	return item.URL, nil
}
