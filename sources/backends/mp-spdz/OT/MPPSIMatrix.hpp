/*
 * MPPSIMatrix.cpp
 *
 */

#ifndef OT_RECTANGLE_HPP_
#define OT_RECTANGLE_HPP_

#include "MPPSIMatrix.h"
#include "Math/Z2k.h"
#include "OT/BitMatrix.h"

#include <assert.h>

template<class U, class V>
const int MPPSIMatrix<U, V>::N_ROWS;
template<class U, class V>
const int MPPSIMatrix<U, V>::N_ROWS_ALLOCATED;

template<class U, class V>
bool MPPSIMatrix<U, V>::operator ==(const MPPSIMatrix<U, V>& other) const
{
	for (int i = 0; i < N_ROWS; i++)
		if (rows[i] != other.rows[i])
			return false;
	return true;
}

template<class U, class V>
MPPSIMatrix<U, V>& MPPSIMatrix<U, V>::operator +=(const MPPSIMatrix<U, V>& other)
{
	for (int i = 0; i < N_ROWS; i++)
		rows[i] += other.rows[i];
	return *this;
}

template<class U, class V>
MPPSIMatrix<U, V> MPPSIMatrix<U, V>::operator -(const MPPSIMatrix<U, V>& other)
{
	MPPSIMatrix<U, V> res = other;
	res.rsub_(*this);
	return res;
}

template<class U, class V>
MPPSIMatrix<U, V>& MPPSIMatrix<U, V>::rsub_(MPPSIMatrix<U, V>& other)
{
	for (int i = 0; i < N_ROWS; i++)
		rows[i] = other.rows[i] - rows[i];
	return *this;
}

template<class U, class V>
MPPSIMatrix<U, V>& MPPSIMatrix<U, V>::sub_(const void* other)
{
	for (int i = 0; i < N_ROWS; i++)
		rows[i] = rows[i] - V(other);
	return *this;
}

template<class U, class V>
void MPPSIMatrix<U, V>::bit_sub(const BitVector& bits, int start)
{
    for (int i = 0; i < N_ROWS; i++)
        rows[i] = rows[i] - bits.get_bit(start + i);
}

template<class U, class V>
void MPPSIMatrix<U, V>::mul(const BitVector& a, const V& b)
{
	assert(a.size() == N_ROWS);
	for (int i = 0; i < N_ROWS; i++)
		rows[i] = b * a.get_bit(i);
}

template<class U, class V>
void MPPSIMatrix<U, V>::randomize(PRNG& G)
{
	for (int i = 0; i < N_ROWS; i++)
		rows[i].randomize(G);
}

template<class U, class V>
void MPPSIMatrix<U, V>::conditional_add_(BitVector& conditions,
		MPPSIMatrix<U, V>& other, int offset)
{
	for (int i = 0; i < N_ROWS; i++)
		if (conditions.get_bit(N_ROWS_ALLOCATED * offset + i))
			rows[i] += other.rows[i];
}

template<class U, class V>
template<class T>
void MPPSIMatrix<U, V>::to(T& result)
{
	result = bigint(0);
	for (int i = 0; i < min(N_ROWS, result.N_BITS); i++)
	{
		result += T(rows[i]) << i;
	}
}

template<class U, class V>
void MPPSIMatrix<U, V>::pack(octetStream& o) const
{
	for (int i = 0; i < N_ROWS; i++)
		rows[i].pack(o);
}

template<class U, class V>
void MPPSIMatrix<U, V>::unpack(octetStream& o)
{
	for (int i = 0; i < N_ROWS; i++)
		rows[i].unpack(o);
}

template<class U, class V>
void MPPSIMatrix<U, V>::print(int i, int j)
{
	(void) j;
	cout << dec << i << ": " << hex << rows[i] << endl;
}

#endif
