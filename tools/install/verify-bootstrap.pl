#!/usr/bin/perl
# Verify a detached Baoboo release signature before allowing the bootstrap to run.
# Stock macOS provides the core Perl SHA, Base64 and big-integer modules.
use strict;
use warnings;
use Math::BigInt try => 'GMP';
use Digest::SHA qw(sha512);
use MIME::Base64 qw(decode_base64);

sub fail {
  print STDERR "Baoboo could not verify the installer signature and safety policy. Nothing was run. Copy the current command from the Baoboo Add page.\n";
  exit 1;
}

my ($file, $sigfile, @keys) = @ARGV;
fail unless defined $sigfile && @keys && -f $file && -f $sigfile
  && -s $file && -s $file <= 1048576 && -s $sigfile && -s $sigfile <= 4096;
open my $fh, '<:raw', $file or fail;
my $bytes = do { local $/; <$fh> };
fail unless defined $bytes && length($bytes) <= 1048576;
my $current_policy = index($bytes, "\n# baoboo-bootstrap-policy: developer-id-v1\n") >= 0;
my $digest = Digest::SHA::sha256_hex($bytes);
close $fh or fail;
my $msg = "baoboo-release-v1\ninstall-macos.sh\n$digest\n";
open my $sfh, '<:raw', $sigfile or fail;
my @sigs = grep { /\A[A-Za-z0-9+\/]{86}==\z/ } map { chomp; $_ } <$sfh>;
close $sfh or fail;
fail unless @sigs;

my $p = Math::BigInt->new(2)->bpow(255)->bsub(19);
my $L = Math::BigInt->new(2)->bpow(252)->badd(Math::BigInt->new('27742317777372353535851937790883648493'));
sub md { $_[0]->copy->bmod($p) }
sub inv { $_[0]->copy->bmodpow($p->copy->bsub(2), $p) }
my $d = md(Math::BigInt->new(-121665)->bmul(inv(Math::BigInt->new(121666))));
my $I = Math::BigInt->new(2)->bmodpow(scalar($p->copy->bsub(1)->bdiv(4)), $p);
sub lenum { Math::BigInt->from_hex(unpack 'H*', scalar reverse $_[0]) }
sub add { my ($P, $Q) = @_; # extended coordinates, unified formula (also doubles)
  my $A = md(($P->[1] - $P->[0]) * ($Q->[1] - $Q->[0])); my $B = md(($P->[1] + $P->[0]) * ($Q->[1] + $Q->[0]));
  my $C = md($P->[3] * 2 * $d * $Q->[3]); my $D = md($P->[2] * 2 * $Q->[2]);
  my ($E, $F, $G, $H) = ($B - $A, $D - $C, $D + $C, $B + $A);
  [md($E * $F), md($G * $H), md($F * $G), md($E * $H)] }
sub mul { my ($s, $P) = @_; my $Q = [map { Math::BigInt->new($_) } 0, 1, 1, 0];
  for my $bit (split //, substr($s->as_bin, 2)) { $Q = add($Q, $Q); $Q = add($Q, $P) if $bit } $Q }
sub decode { my @b = unpack 'C32', $_[0]; my $sign = $b[31] >> 7; $b[31] &= 0x7f; # undef: not a canonical curve point
  my $y = lenum(pack 'C32', @b); return undef if $y >= $p;
  my $u = md($y * $y - 1); my $v = md($d * $y * $y + 1);
  my $x = md($u * $v**3 * ($u * $v**7)->bmodpow(($p - 5) / 8, $p)); my $vx2 = md($v * $x * $x);
  if ($vx2 != md($u)) { return undef if $vx2 != md(-$u); $x = md($x * $I) }
  return undef if $x == 0 && $sign;
  $x = $p - $x if ($x->copy->band(1)) != $sign;
  [$x, $y, Math::BigInt->new(1), md($x * $y)] }
sub encode { my $P = shift; my $zi = inv($P->[2]); my $x = md($P->[0] * $zi); my $y = md($P->[1] * $zi);
  $y = $y + Math::BigInt->new(2)->bpow(255) if $x->copy->band(1); my $h = substr($y->as_hex, 2);
  scalar reverse pack 'H*', ('0' x (64 - length $h)) . $h }
my $Bp = decode(encode([Math::BigInt->new(0), md(Math::BigInt->new(4) * inv(Math::BigInt->new(5))), Math::BigInt->new(1), Math::BigInt->new(0)])) or fail;

# The curve calculation is the installer's existing RFC 8032 verification.
# Neither the public keys nor the verifier itself come from the downloaded script.
for my $key (@keys) {
  next unless $key =~ /\A[A-Za-z0-9+\/]{43}=\z/;
  my $pk = decode_base64($key);
  my $A = decode($pk) or next;
  my $nA = [md(-$A->[0]), $A->[1], $A->[2], md(-$A->[3])];
  for my $line (@sigs) {
    my $sig = decode_base64($line);
    my $R = substr $sig, 0, 32;
    decode($R) or next;
    my $S = lenum(substr $sig, 32);
    next unless $S < $L;
    my $h = lenum(sha512($R . $pk . $msg))->bmod($L);
    if (encode(add(mul($S, $Bp), mul($h, $nA))) eq $R) {
      fail unless $current_policy; # an old signed bootstrap must not run during a partial release update
      exit 0;
    }
  }
}
fail;
