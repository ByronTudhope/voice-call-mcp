package release

import (
	"errors"
	"regexp"
	"strings"
)

// Channel identifies a separate release stream.
type Channel string

const (
	Stable      Channel = "stable"
	Beta        Channel = "beta"
	Development Channel = "development"
)

var semanticVersion = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$`)

var errVersion = errors.New("invalid semantic version")

type version struct {
	numbers []string
	pre     []string
}

func isNumeric(s string) bool {
	for _, c := range s {
		if c < '0' || c > '9' {
			return false
		}
	}
	return len(s) != 0
}

func parseVersion(s string) (version, error) {
	if len(s) > 128 {
		return version{}, errVersion
	}
	match := semanticVersion.FindStringSubmatch(s)
	if match == nil {
		return version{}, errVersion
	}
	v := version{numbers: match[1:4]}
	if match[4] != "" {
		v.pre = strings.Split(match[4], ".")
		for _, identifier := range v.pre {
			if len(identifier) > 1 && identifier[0] == '0' && isNumeric(identifier) {
				return version{}, errVersion
			}
		}
	}
	return v, nil
}

func compareNumber(left, right string) int {
	switch {
	case len(left) < len(right):
		return -1
	case len(left) > len(right):
		return 1
	default:
		return strings.Compare(left, right)
	}
}

// CompareVersions uses SemVer precedence. A leading Git tag "v" is accepted
// for comparison. Build metadata has no effect on precedence.
func CompareVersions(left, right string) (int, error) {
	a, err := parseVersion(strings.TrimPrefix(left, "v"))
	if err != nil {
		return 0, err
	}
	b, err := parseVersion(strings.TrimPrefix(right, "v"))
	if err != nil {
		return 0, err
	}
	return a.compare(b), nil
}

func (a version) compare(b version) int {
	for i := range a.numbers {
		if order := compareNumber(a.numbers[i], b.numbers[i]); order != 0 {
			return order
		}
	}
	if len(a.pre) == 0 && len(b.pre) > 0 {
		return 1
	}
	if len(b.pre) == 0 && len(a.pre) > 0 {
		return -1
	}
	for i := 0; i < min(len(a.pre), len(b.pre)); i++ {
		left, right := a.pre[i], b.pre[i]
		leftNumeric, rightNumeric := isNumeric(left), isNumeric(right)
		var order int
		switch {
		case leftNumeric && rightNumeric:
			order = compareNumber(left, right)
		case leftNumeric:
			return -1
		case rightNumeric:
			return 1
		default:
			order = strings.Compare(left, right)
		}
		if order != 0 {
			return order
		}
	}
	switch {
	case len(a.pre) < len(b.pre):
		return -1
	case len(a.pre) > len(b.pre):
		return 1
	default:
		return 0
	}
}

func validChannel(channel Channel) bool {
	return channel == Stable || channel == Beta || channel == Development
}

func (v version) matchesChannel(channel Channel) bool {
	switch channel {
	case Stable:
		return len(v.pre) == 0
	case Beta:
		return len(v.pre) > 0 && v.pre[0] == "beta"
	case Development:
		return len(v.pre) > 0 && (v.pre[0] == "dev" || v.pre[0] == "development")
	default:
		return false
	}
}

// ValidateChannelVersion checks a plain SemVer against the release channel.
func ValidateChannelVersion(channel Channel, version string) error {
	v, err := parseVersion(version)
	if err != nil {
		return err
	}
	if !v.matchesChannel(channel) {
		return errors.New("version does not match the release channel")
	}
	return nil
}
